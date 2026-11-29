package realtime

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"sync"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/vfs"
)

func createPipeWSConnPair(testObj *testing.T) (*WSConn, *WSConn) {
	testObj.Helper()
	serverConn, clientConn := net.Pipe()
	srvWS := &WSConn{
		rawConn:   serverConn,
		bufReader: bufio.NewReader(serverConn),
		closedCh:  make(chan struct{}),
	}
	cliWS := &WSConn{
		rawConn:      clientConn,
		bufReader:    bufio.NewReader(clientConn),
		isClientSide: true,
		closedCh:     make(chan struct{}),
	}
	testObj.Cleanup(func() {
		srvWS.Close()
		cliWS.Close()
	})
	return srvWS, cliWS
}

func startClientAckDrain(cliWS *WSConn, ackMu *sync.Mutex, receivedAck *CollabWireMessage) (chan struct{}, chan struct{}) {
	drainDone := make(chan struct{})
	ackReady := make(chan struct{})
	var ackOnce sync.Once
	go func() {
		defer close(drainDone)
		for {
			var incoming CollabWireMessage
			if err := cliWS.ReadJSON(&incoming); err != nil {
				return
			}
			if incoming.Type == "collab:base_version" {
				ackMu.Lock()
				*receivedAck = incoming
				ackMu.Unlock()
				ackOnce.Do(func() { close(ackReady) })
			}
		}
	}()
	return drainDone, ackReady
}

func spawnActorMutatorAndRosterReaders(wg *sync.WaitGroup, testObj *testing.T, hub *CollabHub, peer *collabSessionPeer) {
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			peer.writeMu.Lock()
			peer.actor = vfs.AccessContext{
				UserID: "user-initial", SessionID: "sess-updated", APIKeyID: "key-updated",
				PortalType: access.PORTAL_ADMIN, IsAuthenticated: true,
			}
			peer.canWrite = i%2 == 0
			peer.writeMu.Unlock()
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			hub.broadcastRoster(peer.fileID)
			hasOther := hub.HasOtherActiveWriters(peer.fileID, "other-user")
			hasSelf := hub.fileHasUserPeer(peer.fileID, "user-initial")
			if !hasSelf && hasOther {
				testObj.Errorf("unexpected self absence while other writer present")
			}
		}
	}()
}

func spawnDisconnectAndIncomingLoops(ctx context.Context, wg *sync.WaitGroup, testObj *testing.T, hub *CollabHub, peer *collabSessionPeer) {
	go func() {
		defer wg.Done()
		for i := 0; i < 30; i++ {
			hub.DisconnectUserSessions("non-matching-user", "noop")
			hub.DisconnectBySessionID("non-matching-session", "noop")
			hub.DisconnectOtherUserSessions("non-matching-user", "keep", "noop")
			hub.DisconnectByAPIKeyID("non-matching-key", "noop")
		}
	}()
	go func() {
		defer wg.Done()
		payloadBytes, err := json.Marshal(map[string]string{"hint": "B4"})
		if err != nil {
			testObj.Errorf("marshal cursor payload failed: %v", err)
			return
		}
		hub.handleIncomingPeerMessage(ctx, peer, CollabWireMessage{Type: "collab:cursor", Payload: payloadBytes})
		hub.handleIncomingPeerMessage(ctx, peer, CollabWireMessage{Type: "collab:sync", AfterSeq: 5, ClientBaseVersion: 3})
	}()
}

func TestCollabHubPeerActorConcurrentAccessZeroRaceAndSyncAck(testObj *testing.T) {
	hub := NewCollabHub(nil, nil)
	defer hub.Shutdown()

	srvWS, cliWS := createPipeWSConnPair(testObj)
	peer := &collabSessionPeer{
		conn:       srvWS,
		fileID:     "11111111-1111-1111-1111-111111111111",
		baseVer:    3,
		actor:      vfs.AccessContext{UserID: "user-initial", SessionID: "sess-1", APIKeyID: "key-1", PortalType: access.PORTAL_USER, IsAuthenticated: true},
		actorLabel: "Initial Collaborator",
		sendCh:     make(chan collabOutboundMsg, COLLAB_PEER_SEND_BUF),
		stopCh:     make(chan struct{}),
		canWrite:   true,
	}
	hub.joinRoom(peer)
	go hub.runPeerWritePump(peer)

	var receivedBaseAck CollabWireMessage
	var ackMu sync.Mutex
	drainDone, ackReady := startClientAckDrain(cliWS, &ackMu, &receivedBaseAck)

	hub.roomsMu.Lock()
	hub.nextSeq[peer.fileID] = 9
	hub.roomsMu.Unlock()

	var wg sync.WaitGroup
	wg.Add(4)
	spawnActorMutatorAndRosterReaders(&wg, testObj, hub, peer)
	spawnDisconnectAndIncomingLoops(context.Background(), &wg, testObj, hub, peer)
	wg.Wait()

	select {
	case <-ackReady:
	case <-time.After(3 * time.Second):
		testObj.Fatalf("timed out waiting for collab:base_version ack")
	}

	hub.evictPeer(peer)
	cliWS.Close()
	<-drainDone

	ackMu.Lock()
	defer ackMu.Unlock()
	if receivedBaseAck.Type != "collab:base_version" || receivedBaseAck.CurrentVersion != 3 || receivedBaseAck.SeqNum != 9 {
		testObj.Fatalf("expected collab:base_version ack with CurrentVersion=3 SeqNum=9, got %+v", receivedBaseAck)
	}
}
