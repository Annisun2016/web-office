package realtime

import (
	"bufio"
	"bytes"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"weboffice/docspace-server/internal/apperr"
)

const (
	WS_GUID_RFC6455            = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	WS_OPCODE_CONTINUATION     = 0x0
	WS_OPCODE_TEXT             = 0x1
	WS_OPCODE_BINARY           = 0x2
	WS_OPCODE_CLOSE            = 0x8
	WS_OPCODE_PING             = 0x9
	WS_OPCODE_PONG             = 0xA
	WS_MAX_FRAME_BYTES         = 4 << 20
	WS_MAX_MESSAGE_BYTES       = 16 << 20
	WS_EAGER_ALLOC_LIMIT       = 64 << 10
	WS_PROGRESSIVE_CHUNK_BYTES = 32 << 10
	WS_MAX_CONTROL_PAYLOAD     = 125
	WS_READ_DEADLINE           = 75 * time.Second
	WS_PING_INTERVAL           = 25 * time.Second
	WS_WRITE_DEADLINE          = 10 * time.Second
	WS_CLOSE_WRITE_DEADLINE    = 500 * time.Millisecond
	MAX_WS_CONNS_PER_USER      = 48
	MAX_WS_CONNS_PER_ANON_IP   = 24
	MAX_WS_CONNS_GLOBAL        = 4096
)

// ConnQuotaTracker 维护按认证用户、匿名客户端 IP 与进程全局的三级并发 WebSocket 连接配额。
type ConnQuotaTracker struct {
	mu         sync.Mutex
	totalConns int
	byUser     map[string]int
	byAnonIP   map[string]int
	maxPerUser int
	maxPerAnon int
	maxGlobal  int
}

// NewConnQuotaTracker 创建并发 WebSocket 连接配额追踪器。
func NewConnQuotaTracker(maxPerUser int, maxPerAnon int, maxGlobal int) *ConnQuotaTracker {
	return &ConnQuotaTracker{
		byUser:     make(map[string]int),
		byAnonIP:   make(map[string]int),
		maxPerUser: maxPerUser,
		maxPerAnon: maxPerAnon,
		maxGlobal:  maxGlobal,
	}
}

// Acquire 尝试申请一个活跃 WebSocket 配额槽位，超限时返回 429 Too Many Requests，成功时返回幂等释放闭包。
func (tracker *ConnQuotaTracker) Acquire(userID string, isAuthenticated bool, clientIP string) (func(), error) {
	if tracker == nil {
		return func() {}, nil
	}
	tracker.mu.Lock()
	defer tracker.mu.Unlock()
	if tracker.totalConns >= tracker.maxGlobal {
		return nil, apperr.TooManyRequests("websocket global connection limit exceeded")
	}
	cleanUID := strings.TrimSpace(userID)
	if isAuthenticated && cleanUID != "" {
		return tracker.acquireUserSlotLocked(cleanUID)
	}
	return tracker.acquireAnonIPSlotLocked(normalizeQuotaClientIP(clientIP))
}

func (tracker *ConnQuotaTracker) acquireUserSlotLocked(cleanUID string) (func(), error) {
	if tracker.byUser[cleanUID] >= tracker.maxPerUser {
		return nil, apperr.TooManyRequests("too many concurrent websocket connections for current user")
	}
	tracker.byUser[cleanUID]++
	tracker.totalConns++
	var releaseOnce sync.Once
	return func() {
		releaseOnce.Do(func() {
			tracker.mu.Lock()
			defer tracker.mu.Unlock()
			tracker.totalConns--
			if tracker.byUser[cleanUID] <= 1 {
				delete(tracker.byUser, cleanUID)
				return
			}
			tracker.byUser[cleanUID]--
		})
	}, nil
}

func (tracker *ConnQuotaTracker) acquireAnonIPSlotLocked(cleanIP string) (func(), error) {
	if tracker.byAnonIP[cleanIP] >= tracker.maxPerAnon {
		return nil, apperr.TooManyRequests("too many concurrent anonymous websocket connections from client IP")
	}
	tracker.byAnonIP[cleanIP]++
	tracker.totalConns++
	var releaseOnce sync.Once
	return func() {
		releaseOnce.Do(func() {
			tracker.mu.Lock()
			defer tracker.mu.Unlock()
			tracker.totalConns--
			if tracker.byAnonIP[cleanIP] <= 1 {
				delete(tracker.byAnonIP, cleanIP)
				return
			}
			tracker.byAnonIP[cleanIP]--
		})
	}, nil
}

func normalizeQuotaClientIP(clientIP string) string {
	trimmed := strings.TrimSpace(clientIP)
	if trimmed == "" {
		return "unknown"
	}
	return trimmed
}

// WSConn 封装基于标准库 Hijacker 升级后的 RFC 6455 WebSocket 连接，内置写互斥锁与双向 Ping/Pong 心跳保活。
type WSConn struct {
	rawConn      net.Conn
	bufReader    *bufio.Reader
	isClientSide bool
	maxReadBytes atomic.Uint64
	writeMu      sync.Mutex
	closeOnce    sync.Once
	closedCh     chan struct{}
}

// SetMaxReadBytes 收紧当前连接允许读取的单条上行消息与单帧字节上限。
func (ws *WSConn) SetMaxReadBytes(maxMsg uint64) {
	ws.maxReadBytes.Store(maxMsg)
}

func (ws *WSConn) effectiveMaxMessageBytes() uint64 {
	custom := ws.maxReadBytes.Load()
	if custom > 0 && custom < WS_MAX_MESSAGE_BYTES {
		return custom
	}
	return WS_MAX_MESSAGE_BYTES
}

func (ws *WSConn) effectiveMaxFrameBytes() uint64 {
	maxMsg := ws.effectiveMaxMessageBytes()
	if maxMsg < WS_MAX_FRAME_BYTES {
		return maxMsg
	}
	return WS_MAX_FRAME_BYTES
}

// UpgradeHTTPToWebSocket 执行含同源 Origin 防护的标准 RFC 6455 HTTP 101 协议升级握手并启动心跳协程。
func UpgradeHTTPToWebSocket(writer http.ResponseWriter, req *http.Request) (*WSConn, error) {
	return UpgradeHTTPToWebSocketWithOriginCheck(writer, req, nil)
}

// UpgradeHTTPToWebSocketWithOriginCheck 执行 WebSocket 101 升级握手，校验非空 Origin 同源或自定义受信任白名单以防御 CSWSH。
func UpgradeHTTPToWebSocketWithOriginCheck(
	writer http.ResponseWriter,
	req *http.Request,
	allowOriginFn func(origin string) bool,
) (*WSConn, error) {
	secKey, err := validateWebSocketHeaders(req, allowOriginFn)
	if err != nil {
		return nil, err
	}
	hijacker, isHijackable := writer.(http.Hijacker)
	if !isHijackable {
		return nil, fmt.Errorf("realtime.UpgradeHTTPToWebSocket: ResponseWriter does not support Hijacker")
	}
	netConn, rwBuf, err := hijacker.Hijack()
	if err != nil {
		return nil, fmt.Errorf("realtime.UpgradeHTTPToWebSocket hijack: %w", err)
	}
	if err := writeHandshake101(netConn, rwBuf, secKey); err != nil {
		closeNetConnQuietly(netConn)
		return nil, err
	}
	ws := &WSConn{
		rawConn:      netConn,
		bufReader:    rwBuf.Reader,
		isClientSide: false,
		closedCh:     make(chan struct{}),
	}
	go ws.runHeartbeatLoop()
	return ws, nil
}

// IsWebSocketRequestSameOrigin 校验请求 Origin 头是否为空（非浏览器客户端）或与当前请求 Host 同源。
func IsWebSocketRequestSameOrigin(req *http.Request) bool {
	if req == nil {
		return false
	}
	rawOrigin := strings.TrimRight(strings.TrimSpace(req.Header.Get("Origin")), "/")
	if rawOrigin == "" {
		return true
	}
	parsedOrigin, err := url.Parse(rawOrigin)
	if err != nil || (parsedOrigin.Scheme != "http" && parsedOrigin.Scheme != "https") || parsedOrigin.Hostname() == "" {
		return false
	}
	reqHost := strings.TrimSpace(req.Host)
	if reqHost == "" {
		return false
	}
	reqScheme := "http"
	if req.TLS != nil || strings.EqualFold(strings.TrimSpace(req.Header.Get("X-Forwarded-Proto")), "https") {
		reqScheme = "https"
	}
	selfURL, selfErr := url.Parse(reqScheme + "://" + reqHost)
	if selfErr != nil || selfURL.Hostname() == "" {
		return false
	}
	return strings.EqualFold(parsedOrigin.Scheme, selfURL.Scheme) &&
		strings.EqualFold(parsedOrigin.Hostname(), selfURL.Hostname()) &&
		effectiveWebSocketOriginPort(parsedOrigin) == effectiveWebSocketOriginPort(selfURL)
}

func effectiveWebSocketOriginPort(parsedURL *url.URL) string {
	if port := parsedURL.Port(); port != "" {
		return port
	}
	if strings.EqualFold(parsedURL.Scheme, "https") {
		return "443"
	}
	return "80"
}

func validateWebSocketHeaders(req *http.Request, allowOriginFn func(origin string) bool) (string, error) {
	if !strings.EqualFold(strings.TrimSpace(req.Header.Get("Upgrade")), "websocket") {
		return "", fmt.Errorf("realtime.UpgradeHTTPToWebSocket: missing Upgrade: websocket header")
	}
	secKey := strings.TrimSpace(req.Header.Get("Sec-WebSocket-Key"))
	if secKey == "" {
		return "", fmt.Errorf("realtime.UpgradeHTTPToWebSocket: missing Sec-WebSocket-Key")
	}
	rawOrigin := strings.TrimSpace(req.Header.Get("Origin"))
	if rawOrigin != "" && !IsWebSocketRequestSameOrigin(req) {
		if allowOriginFn == nil || !allowOriginFn(rawOrigin) {
			return "", fmt.Errorf("realtime.UpgradeHTTPToWebSocket: cross-origin websocket request rejected")
		}
	}
	return secKey, nil
}

func writeHandshake101(netConn net.Conn, rwBuf *bufio.ReadWriter, secKey string) error {
	if clearErr := netConn.SetDeadline(time.Time{}); clearErr != nil {
		return fmt.Errorf("realtime.writeHandshake101 clear deadline: %w", clearErr)
	}
	acceptVal := ComputeWebSocketAccept(secKey)
	handshakeResp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + acceptVal + "\r\n\r\n"
	if _, err := rwBuf.WriteString(handshakeResp); err != nil {
		return fmt.Errorf("realtime.writeHandshake101 write: %w", err)
	}
	if err := rwBuf.Flush(); err != nil {
		return fmt.Errorf("realtime.writeHandshake101 flush: %w", err)
	}
	if dlErr := netConn.SetReadDeadline(time.Now().Add(WS_READ_DEADLINE)); dlErr != nil {
		return fmt.Errorf("realtime.writeHandshake101 set read deadline: %w", dlErr)
	}
	return nil
}

func (ws *WSConn) runHeartbeatLoop() {
	ticker := time.NewTicker(WS_PING_INTERVAL)
	defer ticker.Stop()
	for {
		select {
		case <-ws.closedCh:
			return
		case <-ticker.C:
			if err := ws.writeFrame(WS_OPCODE_PING, nil, false); err != nil {
				ws.Close()
				return
			}
		}
	}
}

// WrapClientConn 将已完成 101 握手的客户端底层连接包装为受控客户端 WSConn（供集成测试与 SDK 拨号复用）。
func WrapClientConn(netConn net.Conn, reader *bufio.Reader) *WSConn {
	return &WSConn{
		rawConn:      netConn,
		bufReader:    reader,
		isClientSide: true,
		closedCh:     make(chan struct{}),
	}
}

// ComputeWebSocketAccept 按 RFC 6455 计算 Sec-WebSocket-Accept 摘要。
func ComputeWebSocketAccept(secKey string) string {
	hash := sha1.Sum([]byte(secKey + WS_GUID_RFC6455))
	return base64.StdEncoding.EncodeToString(hash[:])
}

// DiscardNextTextMessage 读取并丢弃下一条上行文本消息（自动处理控制帧与上限校验，不执行 JSON 反序列化）。
func (ws *WSConn) DiscardNextTextMessage() error {
	_, err := ws.readNextTextMessage()
	return err
}

// ReadJSON 循环读取下一条完整文本消息（支持 RFC 6455 分片重组、自动对答 Ping 并拒绝未知 Opcode），反序列化至 target。
func (ws *WSConn) ReadJSON(target any) error {
	msgBytes, err := ws.readNextTextMessage()
	if err != nil {
		return err
	}
	if err := json.Unmarshal(msgBytes, target); err != nil {
		return fmt.Errorf("realtime.ReadJSON unmarshal: %w", err)
	}
	return nil
}

func (ws *WSConn) readNextTextMessage() ([]byte, error) {
	var fragBuf []byte
	inFragment := false
	maxMsgBytes := int(ws.effectiveMaxMessageBytes())
	for {
		isFin, opcode, payload, err := ws.readSingleFrame()
		if err != nil {
			return nil, err
		}
		if opcode >= 0x8 {
			if ctrlErr := ws.handleControlFrame(opcode, payload); ctrlErr != nil {
				return nil, ctrlErr
			}
			continue
		}
		isDone, completeMsg, dataErr := appendOrFinishTextFragment(&fragBuf, &inFragment, isFin, opcode, payload, maxMsgBytes)
		if dataErr != nil {
			return nil, dataErr
		}
		if isDone {
			return completeMsg, nil
		}
	}
}

func (ws *WSConn) handleControlFrame(opcode byte, payload []byte) error {
	switch opcode {
	case WS_OPCODE_PING:
		return ws.writeFrame(WS_OPCODE_PONG, payload, ws.isClientSide)
	case WS_OPCODE_PONG:
		return nil
	case WS_OPCODE_CLOSE:
		ws.Close()
		return io.EOF
	default:
		return fmt.Errorf("realtime.WSConn unsupported control opcode 0x%x", opcode)
	}
}

func appendOrFinishTextFragment(
	fragBuf *[]byte,
	inFragment *bool,
	isFin bool,
	opcode byte,
	payload []byte,
	maxMsgBytes int,
) (bool, []byte, error) {
	switch opcode {
	case WS_OPCODE_TEXT:
		if *inFragment {
			return false, nil, fmt.Errorf("realtime.WSConn unexpected new text frame before FIN")
		}
		if len(payload) > maxMsgBytes {
			return false, nil, fmt.Errorf("realtime.WSConn text message exceeds max %d", maxMsgBytes)
		}
		if isFin {
			return true, payload, nil
		}
		*inFragment = true
		*fragBuf = append((*fragBuf)[:0], payload...)
		return false, nil, nil
	case WS_OPCODE_CONTINUATION:
		if !*inFragment {
			return false, nil, fmt.Errorf("realtime.WSConn unexpected continuation frame without start")
		}
		if len(*fragBuf)+len(payload) > maxMsgBytes {
			return false, nil, fmt.Errorf("realtime.WSConn reassembled message exceeds max %d", maxMsgBytes)
		}
		*fragBuf = append(*fragBuf, payload...)
		if isFin {
			*inFragment = false
			return true, *fragBuf, nil
		}
		return false, nil, nil
	default:
		return false, nil, fmt.Errorf("realtime.WSConn unsupported data opcode 0x%x", opcode)
	}
}

// WriteTextBytes 线程安全地发送已完成编码的 UTF-8 文本帧字节（供广播单次序列化多路复用）。
func (ws *WSConn) WriteTextBytes(encoded []byte) error {
	return ws.writeFrame(WS_OPCODE_TEXT, encoded, false)
}

// WriteJSON 线程安全地将任意结构编码为服务端未掩码 UTF-8 文本帧发送。
func (ws *WSConn) WriteJSON(payload any) error {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("realtime.WriteJSON marshal: %w", err)
	}
	return ws.writeFrame(WS_OPCODE_TEXT, encoded, false)
}

// WriteMaskedClientJSON 以客户端标准掩码格式发送 JSON 文本帧（供测试客户端使用）。
func (ws *WSConn) WriteMaskedClientJSON(payload any) error {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("realtime.WriteMaskedClientJSON marshal: %w", err)
	}
	return ws.writeFrame(WS_OPCODE_TEXT, encoded, true)
}

// WriteMaskedClientPing 以客户端掩码格式发送 RFC 6455 Ping 控制帧（供集成测试验证心跳对答）。
func (ws *WSConn) WriteMaskedClientPing(payload []byte) error {
	return ws.writeFrame(WS_OPCODE_PING, payload, true)
}

// WriteMaskedClientFragment 以客户端掩码格式发送任意分片帧（供集成测试验证 RFC 6455 分片重组）。
func (ws *WSConn) WriteMaskedClientFragment(opcode byte, isFin bool, payload []byte) error {
	return ws.writeRawFrameWithOptions(opcode, isFin, payload, true, WS_WRITE_DEADLINE)
}

// Close 退出后台心跳协程、以 500ms 短超时发送关闭控制帧并幂等关闭底层 TCP 连接。
func (ws *WSConn) Close() {
	ws.closeOnce.Do(func() {
		if ws.closedCh != nil {
			close(ws.closedCh)
		}
		if err := ws.writeRawFrameWithOptions(WS_OPCODE_CLOSE, true, nil, ws.isClientSide, WS_CLOSE_WRITE_DEADLINE); err != nil && !errors.Is(err, net.ErrClosed) {
			closeNetConnQuietly(ws.rawConn)
			return
		}
		closeNetConnQuietly(ws.rawConn)
	})
}

func (ws *WSConn) refreshServerReadDeadline() {
	if ws.isClientSide || ws.rawConn == nil {
		return
	}
	if err := ws.rawConn.SetReadDeadline(time.Now().Add(WS_READ_DEADLINE)); err != nil && !errors.Is(err, net.ErrClosed) {
		slog.Debug("refresh websocket read deadline warning", "err", err)
	}
}

func (ws *WSConn) readSingleFrame() (bool, byte, []byte, error) {
	ws.refreshServerReadDeadline()
	var hdr [2]byte
	if _, err := io.ReadFull(ws.bufReader, hdr[:]); err != nil {
		return false, 0, nil, err
	}
	isFin := (hdr[0] & 0x80) != 0
	rsvBits := hdr[0] & 0x70
	opcode := hdr[0] & 0x0F
	isMasked := (hdr[1] & 0x80) != 0
	baseLen := hdr[1] & 0x7F
	if err := validateIncomingFrameHeader(ws.isClientSide, isFin, rsvBits, opcode, isMasked, baseLen); err != nil {
		return false, 0, nil, err
	}
	payloadLen, err := readExtendedLength(ws.bufReader, baseLen, ws.effectiveMaxFrameBytes())
	if err != nil {
		return false, 0, nil, err
	}
	payload, err := readFramePayloadBytes(ws.bufReader, payloadLen, isMasked)
	if err != nil {
		return false, 0, nil, err
	}
	ws.refreshServerReadDeadline()
	return isFin, opcode, payload, nil
}

func validateIncomingFrameHeader(
	isClientSide bool,
	isFin bool,
	rsvBits byte,
	opcode byte,
	isMasked bool,
	baseLen byte,
) error {
	if rsvBits != 0 {
		return fmt.Errorf("realtime.readSingleFrame: non-zero RSV bits 0x%x rejected", rsvBits)
	}
	if !isClientSide && !isMasked {
		return fmt.Errorf("realtime.readSingleFrame: unmasked client frame rejected by RFC 6455")
	}
	if opcode >= 0x8 && (!isFin || baseLen > WS_MAX_CONTROL_PAYLOAD) {
		return fmt.Errorf("realtime.readSingleFrame: control frame must not be fragmented and payload <= 125")
	}
	return nil
}

func readFramePayloadBytes(reader io.Reader, payloadLen uint64, isMasked bool) ([]byte, error) {
	var maskKey [4]byte
	if isMasked {
		if _, err := io.ReadFull(reader, maskKey[:]); err != nil {
			return nil, err
		}
	}
	if payloadLen > WS_EAGER_ALLOC_LIMIT {
		return readLargePayloadProgressive(reader, payloadLen, isMasked, maskKey)
	}
	payload := make([]byte, int(payloadLen))
	if payloadLen > 0 {
		if _, err := io.ReadFull(reader, payload); err != nil {
			return nil, err
		}
	}
	unmaskPayloadInPlace(payload, isMasked, maskKey)
	return payload, nil
}

func readLargePayloadProgressive(
	reader io.Reader,
	payloadLen uint64,
	isMasked bool,
	maskKey [4]byte,
) ([]byte, error) {
	limited := io.LimitReader(reader, int64(payloadLen))
	var buf bytes.Buffer
	buf.Grow(WS_EAGER_ALLOC_LIMIT)
	var chunk [WS_PROGRESSIVE_CHUNK_BYTES]byte
	for uint64(buf.Len()) < payloadLen {
		numRead, readErr := limited.Read(chunk[:])
		if numRead > 0 {
			buf.Write(chunk[:numRead])
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) && uint64(buf.Len()) < payloadLen {
				return nil, io.ErrUnexpectedEOF
			}
			if !errors.Is(readErr, io.EOF) {
				return nil, readErr
			}
		}
	}
	payload := buf.Bytes()
	unmaskPayloadInPlace(payload, isMasked, maskKey)
	return payload, nil
}

func unmaskPayloadInPlace(payload []byte, isMasked bool, maskKey [4]byte) {
	if !isMasked {
		return
	}
	for i := range payload {
		payload[i] ^= maskKey[i%4]
	}
}

func readExtendedLength(reader io.Reader, baseLen byte, maxFrameBytes uint64) (uint64, error) {
	var length uint64
	switch baseLen {
	case 126:
		var ext16 [2]byte
		if _, err := io.ReadFull(reader, ext16[:]); err != nil {
			return 0, err
		}
		length = uint64(binary.BigEndian.Uint16(ext16[:]))
	case 127:
		var ext64 [8]byte
		if _, err := io.ReadFull(reader, ext64[:]); err != nil {
			return 0, err
		}
		length = binary.BigEndian.Uint64(ext64[:])
	default:
		length = uint64(baseLen)
	}
	if length > maxFrameBytes {
		return 0, fmt.Errorf("realtime.readExtendedLength frame size %d exceeds max %d", length, maxFrameBytes)
	}
	return length, nil
}

func (ws *WSConn) writeFrame(opcode byte, payload []byte, useClientMask bool) error {
	return ws.writeRawFrameWithOptions(opcode, true, payload, useClientMask, WS_WRITE_DEADLINE)
}

func (ws *WSConn) writeRawFrameWithOptions(
	opcode byte,
	isFin bool,
	payload []byte,
	useClientMask bool,
	deadline time.Duration,
) error {
	ws.writeMu.Lock()
	defer ws.writeMu.Unlock()

	if err := ws.rawConn.SetWriteDeadline(time.Now().Add(deadline)); err != nil {
		return err
	}
	frameBytes := encodeWebSocketFrameWithFin(opcode, isFin, payload, useClientMask)
	_, err := ws.rawConn.Write(frameBytes)
	return err
}

func encodeWebSocketFrameWithFin(opcode byte, isFin bool, payload []byte, useClientMask bool) []byte {
	finBit := byte(0)
	if isFin {
		finBit = 0x80
	}
	maskBit := byte(0)
	if useClientMask {
		maskBit = 0x80
	}
	header := []byte{finBit | (opcode & 0x0F)}
	pLen := len(payload)
	switch {
	case pLen < 126:
		header = append(header, maskBit|byte(pLen))
	case pLen <= 65535:
		header = append(header, maskBit|126, byte(pLen>>8), byte(pLen))
	default:
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(pLen))
		header = append(header, maskBit|127)
		header = append(header, ext[:]...)
	}
	if !useClientMask {
		return append(header, payload...)
	}
	maskKey := [4]byte{0x37, 0xFA, 0x21, 0x3D}
	header = append(header, maskKey[:]...)
	masked := make([]byte, pLen)
	for i := range payload {
		masked[i] = payload[i] ^ maskKey[i%4]
	}
	return append(header, masked...)
}

func closeNetConnQuietly(conn net.Conn) {
	if conn == nil {
		return
	}
	if err := conn.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
		slog.Debug("close websocket underlying net.Conn warning", "err", err)
	}
}
