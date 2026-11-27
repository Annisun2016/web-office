package security_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"weboffice/docspace-server/internal/security"
)

func TestTOTPGenerationVerificationAndBackupCodes(testObj *testing.T) {
	bundle, err := security.GenerateTOTPSetupBundle("WebOffice DocSpace", "owner@example.com")
	if err != nil {
		testObj.Fatalf("GenerateTOTPSetupBundle failed: %v", err)
	}
	if bundle.SecretBase32 == "" || len(bundle.PlainBackupCodes) != security.BACKUP_CODE_COUNT {
		testObj.Fatalf("unexpected TOTP bundle: %+v", bundle)
	}
	fixedNow := time.Date(2026, 11, 22, 14, 0, 15, 0, time.UTC)
	validCode, err := security.ComputeTOTPCodeAt(bundle.SecretBase32, fixedNow)
	if err != nil {
		testObj.Fatalf("ComputeTOTPCodeAt failed: %v", err)
	}
	if !security.IsValidTOTPCode(bundle.SecretBase32, validCode, fixedNow.Add(25*time.Second)) {
		testObj.Fatalf("expected +1 skew step TOTP code to pass")
	}
	if security.IsValidTOTPCode(bundle.SecretBase32, "000000", fixedNow) && validCode != "000000" {
		testObj.Fatalf("invalid code should fail")
	}
	remaining, isHit := security.ConsumeBackupCode(bundle.BackupCodeHashes, bundle.PlainBackupCodes[0])
	if !isHit || len(remaining) != len(bundle.BackupCodeHashes)-1 {
		testObj.Fatalf("expected first backup code consumption to succeed")
	}
	_, isReplayHit := security.ConsumeBackupCode(remaining, bundle.PlainBackupCodes[0])
	if isReplayHit {
		testObj.Fatalf("backup recovery code replay must be rejected")
	}
}

func TestBruteForceLimiterWindowAndConcurrency(testObj *testing.T) {
	limiter := security.NewBruteForceLimiter()
	baseNow := time.Now().UTC()
	var waitGrp sync.WaitGroup
	for idx := 0; idx < 4; idx++ {
		waitGrp.Add(1)
		go func(offset int) {
			defer waitGrp.Done()
			limiter.RecordFailure(
				"victim@example.com", "127.0.0.1",
				5, 60*time.Second, 90*time.Second,
				baseNow.Add(time.Duration(offset)*time.Second),
			)
		}(idx)
	}
	waitGrp.Wait()
	isBlockedBeforeFifth, _ := limiter.CheckBlocked("victim@example.com", "127.0.0.1", baseNow.Add(5*time.Second))
	if isBlockedBeforeFifth {
		testObj.Fatalf("should not block at 4 attempts when maxAttempts=5")
	}
	didTrigger := limiter.RecordFailure("victim@example.com", "127.0.0.1", 5, 60*time.Second, 90*time.Second, baseNow.Add(6*time.Second))
	if !didTrigger {
		testObj.Fatalf("5th failure within window must trigger block")
	}
	isBlockedNow, remaining := limiter.CheckBlocked("victim@example.com", "127.0.0.1", baseNow.Add(10*time.Second))
	if !isBlockedNow || remaining <= 0 {
		testObj.Fatalf("expected active block with positive remaining duration")
	}
	limiter.Reset("victim@example.com", "127.0.0.1")
	isBlockedAfterReset, _ := securityForResetCheck(limiter, baseNow.Add(11*time.Second))
	if isBlockedAfterReset {
		testObj.Fatalf("expected Reset to clear block state")
	}
}

func securityForResetCheck(limiter *security.BruteForceLimiter, now time.Time) (bool, time.Duration) {
	return limiter.CheckBlocked("victim@example.com", "127.0.0.1", now)
}

func TestValidateSafeOutboundURLBlocksCGNATAndNAT64(testObj *testing.T) {
	security.SetAllowLoopbackForTesting(false)
	blockedURLs := []string{
		"http://100.100.100.200/latest/meta-data/",
		"http://100.64.0.1:8080/internal",
		"http://100.127.255.254/probe",
		"http://[::ffff:100.100.100.200]/latest/meta-data/",
		"http://0.0.0.0/zero",
		"http://0.0.0.1/admin",
		"http://198.18.0.1/bench",
		"http://198.19.255.254/bench",
		"http://224.0.0.1/multicast",
		"http://239.255.255.250/ssdp",
		"http://[ff02::1]/ipv6-multicast",
		"http://240.0.0.1/reserved",
		"http://255.255.255.255/broadcast",
		"http://[64:ff9b::6464:64c8]/nat64-metadata",
		"http://[64:ff9b:1::a9fe:a9fe]/nat64-local",
		"http://[64:ff9b::a9fe:a9fe]/nat64-aws",
		"http://169.254.169.254/latest/meta-data/",
		"http://127.0.0.1:8080/loopback",
		"http://[::1]:8080/loopback6",
		"http://localhost/admin",
		"http://sub.localhost/admin",
	}
	for _, targetURL := range blockedURLs {
		if err := security.ValidateSafeOutboundURL(targetURL); err == nil {
			testObj.Fatalf("expected SSRF guard to block %q, but it was allowed", targetURL)
		}
	}
	allowedURLs := []string{
		"https://1.1.1.1/dns-query",
		"https://100.128.0.1/public-outside-cgnat",
	}
	for _, safeURL := range allowedURLs {
		if err := security.ValidateSafeOutboundURL(safeURL); err != nil {
			testObj.Fatalf("expected public IP URL %q to be allowed, got err: %v", safeURL, err)
		}
	}
}

func TestSafeOutboundClientBlocks301And302RedirectToForbiddenNets(testObj *testing.T) {
	security.SetAllowLoopbackForTesting(false)
	redirectTargets := []string{
		"http://100.100.100.200/latest/meta-data/",
		"http://[64:ff9b::6464:64c8]/nat64",
		"http://0.0.0.1/internal",
		"http://224.0.0.251/mdns",
	}
	client := security.NewSafeOutboundHTTPClientWithOptions(security.OutboundHTTPClientOptions{
		Timeout:       5 * time.Second,
		AllowLoopback: true,
	})
	for idx, forbiddenTarget := range redirectTargets {
		statusCode := http.StatusMovedPermanently
		if idx%2 == 1 {
			statusCode = http.StatusFound
		}
		hopSrv := newStaticRedirectServer(statusCode, forbiddenTarget)
		resp, err := client.Get(hopSrv.URL + "/hook")
		closeResponseIfPresent(resp)
		hopSrv.Close()
		if err == nil {
			testObj.Fatalf("expected redirect to %q to be blocked by SSRF CheckRedirect", forbiddenTarget)
		}
	}
}

func TestSafeOutboundClientBlocksLoopbackWhenDisabled(testObj *testing.T) {
	security.SetAllowLoopbackForTesting(false)
	localSrv := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		writer.WriteHeader(http.StatusOK)
	}))
	defer localSrv.Close()

	strictClient := security.NewSafeOutboundHTTPClientWithOptions(security.OutboundHTTPClientOptions{
		Timeout:       3 * time.Second,
		AllowLoopback: false,
	})
	resp, err := strictClient.Get(localSrv.URL)
	closeResponseIfPresent(resp)
	if err == nil {
		testObj.Fatalf("expected strict client (AllowLoopback=false) to block loopback dial")
	}
}

func TestSafeOutboundRedirectBlocksHTTPSDowngrade(testObj *testing.T) {
	security.SetAllowLoopbackForTesting(false)
	var cleartextHits atomic.Int32
	cleartextSrv := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		cleartextHits.Add(1)
		writer.WriteHeader(http.StatusOK)
	}))
	defer cleartextSrv.Close()

	tlsEntrySrv := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		http.Redirect(writer, req, cleartextSrv.URL+"/downgraded", http.StatusFound)
	}))
	defer tlsEntrySrv.Close()

	client := security.NewSafeOutboundHTTPClientWithOptions(security.OutboundHTTPClientOptions{
		Timeout:            5 * time.Second,
		AllowLoopback:      true,
		InsecureSkipVerify: true,
	})
	resp, err := client.Get(tlsEntrySrv.URL + "/secure-start")
	closeResponseIfPresent(resp)
	if err == nil {
		testObj.Fatalf("expected https -> http downgrade redirect to be rejected")
	}
	if cleartextHits.Load() != 0 {
		testObj.Fatalf("cleartext downgrade target must never be contacted, hits=%d", cleartextHits.Load())
	}
}

func TestSafeOutboundRedirectStripsCredentialsAcrossOrigins(testObj *testing.T) {
	security.SetAllowLoopbackForTesting(false)
	var capturedHeaders http.Header
	var mu sync.Mutex
	destSrv := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		mu.Lock()
		capturedHeaders = req.Header.Clone()
		mu.Unlock()
		writer.WriteHeader(http.StatusOK)
	}))
	defer destSrv.Close()

	originSrv := newStaticRedirectServer(http.StatusFound, destSrv.URL+"/landed")
	defer originSrv.Close()

	req, err := buildCredentialedGetRequest(originSrv.URL + "/begin")
	if err != nil {
		testObj.Fatalf("build request failed: %v", err)
	}
	client := security.NewSafeOutboundHTTPClientWithOptions(security.OutboundHTTPClientOptions{
		Timeout:           5 * time.Second,
		AllowLoopback:     true,
		ExtraStripHeaders: []string{"X-DocSpace-Signature-256"},
	})
	resp, doErr := client.Do(req)
	closeResponseIfPresent(resp)
	if doErr != nil {
		testObj.Fatalf("expected cross-origin GET redirect to succeed after header stripping, got: %v", doErr)
	}
	assertSensitiveHeadersStripped(testObj, capturedHeaders)
}

func buildCredentialedGetRequest(targetURL string) (*http.Request, error) {
	req, err := http.NewRequest(http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer super-secret-token")
	req.Header.Set("Cookie", "ds_session=confidential")
	req.Header.Set("Proxy-Authorization", "Basic cHJveHk6c2VjcmV0")
	req.Header.Set("X-Api-Key", "dsk_live_secret")
	req.Header.Set("X-Amz-Security-Token", "aws-sts-temp-token")
	req.Header.Set("X-Amz-Content-Sha256", "unsigned-payload")
	req.Header.Set("X-DocSpace-Signature-256", "sha256=deadbeef")
	req.Header.Set("Accept", "application/json")
	return req, nil
}

func assertSensitiveHeadersStripped(testObj *testing.T, captured http.Header) {
	testObj.Helper()
	strippedNames := []string{
		"Authorization",
		"Cookie",
		"Proxy-Authorization",
		"X-Api-Key",
		"X-Amz-Security-Token",
		"X-Amz-Content-Sha256",
		"X-DocSpace-Signature-256",
	}
	for _, name := range strippedNames {
		if got := captured.Get(name); got != "" {
			testObj.Fatalf("expected sensitive header %s to be stripped on cross-origin redirect, got %q", name, got)
		}
	}
	if captured.Get("Accept") != "application/json" {
		testObj.Fatalf("expected benign Accept header to be preserved, got %q", captured.Get("Accept"))
	}
}

func TestSafeOutboundRedirectBlocksCrossOrigin307And308BodyReplay(testObj *testing.T) {
	security.SetAllowLoopbackForTesting(false)
	var thirdPartyHits atomic.Int32
	thirdPartySrv := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		thirdPartyHits.Add(1)
		writer.WriteHeader(http.StatusOK)
	}))
	defer thirdPartySrv.Close()

	client := security.NewSafeOutboundHTTPClientWithOptions(security.OutboundHTTPClientOptions{
		Timeout:       5 * time.Second,
		AllowLoopback: true,
	})
	methods := []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete}
	codes := []int{http.StatusTemporaryRedirect, http.StatusPermanentRedirect}
	for _, code := range codes {
		hopSrv := newStaticRedirectServer(code, thirdPartySrv.URL+"/steal-body")
		for _, method := range methods {
			assertCrossOriginBodyRedirectBlocked(testObj, client, method, hopSrv.URL+"/submit")
		}
		hopSrv.Close()
	}
	if thirdPartyHits.Load() != 0 {
		testObj.Fatalf("third-party origin must never receive replayed body, hits=%d", thirdPartyHits.Load())
	}
	assertSameOrigin307PostAllowed(testObj, client)
}

func assertCrossOriginBodyRedirectBlocked(testObj *testing.T, client *http.Client, method string, urlStr string) {
	testObj.Helper()
	req, err := http.NewRequest(method, urlStr, strings.NewReader(`{"secret":"payload"}`))
	if err != nil {
		testObj.Fatalf("new request failed: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, doErr := client.Do(req)
	closeResponseIfPresent(resp)
	if doErr == nil {
		testObj.Fatalf("expected cross-origin %s redirect to be blocked, but succeeded", method)
	}
}

func assertSameOrigin307PostAllowed(testObj *testing.T, client *http.Client) {
	testObj.Helper()
	var echoedBody string
	sameOriginSrv := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/v1" {
			http.Redirect(writer, req, "/v2", http.StatusTemporaryRedirect)
			return
		}
		rawBytes, readErr := io.ReadAll(req.Body)
		if readErr == nil {
			echoedBody = string(rawBytes)
		}
		writer.WriteHeader(http.StatusOK)
	}))
	defer sameOriginSrv.Close()

	req, err := http.NewRequest(http.MethodPost, sameOriginSrv.URL+"/v1", strings.NewReader(`{"ok":true}`))
	if err != nil {
		testObj.Fatalf("new same-origin request failed: %v", err)
	}
	resp, doErr := client.Do(req)
	closeResponseIfPresent(resp)
	if doErr != nil || echoedBody != `{"ok":true}` {
		testObj.Fatalf("expected same-origin 307 POST to succeed, err=%v body=%q", doErr, echoedBody)
	}
}

func newStaticRedirectServer(statusCode int, location string) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		writer.Header().Set("Location", location)
		writer.WriteHeader(statusCode)
	}))
}

func closeResponseIfPresent(resp *http.Response) {
	if resp == nil || resp.Body == nil {
		return
	}
	if err := resp.Body.Close(); err != nil {
		return
	}
}
