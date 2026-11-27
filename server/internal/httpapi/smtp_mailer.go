package httpapi

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/mail"
	"net/smtp"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/security"
)

func isAllowedSubmissionSMTPPort(port int) bool {
	return port == 25 || port == 465 || port == 587 || port == 2525
}

func rejectSMTPControlChars(fieldLabel string, rawVal string) error {
	if strings.ContainsAny(rawVal, "\r\n\x00") {
		return apperr.BadRequest(fieldLabel + " 包含非法换行符或空字节控制字符")
	}
	return nil
}

func parseStrictSMTPEnvelopeEmail(fieldLabel string, rawEmail string) (string, error) {
	if err := rejectSMTPControlChars(fieldLabel, rawEmail); err != nil {
		return "", err
	}
	trimmed := strings.TrimSpace(rawEmail)
	if trimmed == "" {
		return "", apperr.BadRequest(fieldLabel + " 邮箱地址不能为空")
	}
	parsedAddr, err := mail.ParseAddress(trimmed)
	if err != nil || parsedAddr == nil {
		return "", apperr.BadRequest(fieldLabel + " 邮箱地址格式不合法")
	}
	pureAddr := strings.TrimSpace(parsedAddr.Address)
	atIdx := strings.Index(pureAddr, "@")
	if atIdx <= 0 || atIdx != strings.LastIndex(pureAddr, "@") || atIdx >= len(pureAddr)-1 || strings.ContainsAny(pureAddr, " \t\r\n\x00<>") {
		return "", apperr.BadRequest(fieldLabel + " 邮箱地址格式不合法")
	}
	return pureAddr, nil
}

func (srv *Server) loadPortalSMTPConfigCtx(ctx context.Context) smtpConfigView {
	out := smtpConfigView{Port: 587, UseTLS: true}
	if srv.pool == nil {
		return out
	}
	var raw []byte
	if srv.pool.QueryRow(ctx, "SELECT COALESCE(smtp_config_json, '{}'::jsonb) FROM portal_settings WHERE singleton_id = 1").Scan(&raw) == nil {
		if json.Unmarshal(raw, &out) != nil {
			out = smtpConfigView{Port: 587, UseTLS: true}
		}
	}
	return out
}

func (srv *Server) sendPortalMailAsync(recipientEmail string, subject string, bodyText string) {
	cleanTo := strings.TrimSpace(recipientEmail)
	if srv.pool == nil || cleanTo == "" || !strings.Contains(cleanTo, "@") {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		cfg := srv.loadPortalSMTPConfigCtx(ctx)
		if strings.TrimSpace(cfg.Host) == "" {
			return
		}
		if err := deliverSMTPMessage(ctx, cfg, cleanTo, subject, bodyText); err != nil {
			slog.Warn("async SMTP notification delivery failed", "to", cleanTo, "err", err)
		}
	}()
}

func probeSMTPHandshake(ctx context.Context, cfg smtpConfigView) error {
	smtpClient, err := dialAndHandshakeSMTPClient(ctx, cfg)
	if err != nil {
		return err
	}
	if quitErr := smtpClient.Quit(); quitErr != nil {
		if closeErr := smtpClient.Close(); closeErr != nil {
			slog.Debug("close smtp client after quit failed", "err", closeErr)
		}
	}
	return nil
}

func resolveValidatedEnvelopeAddresses(cfg smtpConfigView, recipient string, subject string) (string, string, error) {
	if err := rejectSMTPControlChars("Subject", subject); err != nil {
		return "", "", err
	}
	rawFrom := strings.TrimSpace(cfg.FromEmail)
	if rawFrom == "" {
		rawFrom = strings.TrimSpace(cfg.Username)
	}
	if rawFrom == "" {
		rawFrom = "noreply@" + strings.TrimSpace(cfg.Host)
	}
	if err := rejectSMTPControlChars("From", cfg.FromEmail); err != nil {
		return "", "", err
	}
	pureFrom, fromErr := parseStrictSMTPEnvelopeEmail("From", rawFrom)
	if fromErr != nil {
		return "", "", fromErr
	}
	pureTo, toErr := parseStrictSMTPEnvelopeEmail("To", recipient)
	if toErr != nil {
		return "", "", toErr
	}
	return pureFrom, pureTo, nil
}

func deliverSMTPMessage(ctx context.Context, cfg smtpConfigView, recipient string, subject string, bodyText string) error {
	pureFrom, pureTo, addrErr := resolveValidatedEnvelopeAddresses(cfg, recipient, subject)
	if addrErr != nil {
		return addrErr
	}
	smtpClient, err := dialAndHandshakeSMTPClient(ctx, cfg)
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := smtpClient.Close(); closeErr != nil {
			slog.Debug("close smtp client warning", "err", closeErr)
		}
	}()
	if err := smtpClient.Mail(pureFrom); err != nil {
		return apperr.BadRequest("SMTP MAIL FROM 失败: " + err.Error())
	}
	if err := smtpClient.Rcpt(pureTo); err != nil {
		return apperr.BadRequest("SMTP RCPT TO 失败: " + err.Error())
	}
	writer, err := smtpClient.Data()
	if err != nil {
		return apperr.BadRequest("SMTP DATA 失败: " + err.Error())
	}
	msgBytes := buildRFC5322PlainMail(pureFrom, pureTo, subject, bodyText)
	if _, err := writer.Write(msgBytes); err != nil {
		return apperr.BadRequest("SMTP 写入邮件正文失败: " + err.Error())
	}
	if err := writer.Close(); err != nil {
		return apperr.BadRequest("SMTP 提交邮件失败: " + err.Error())
	}
	if quitErr := smtpClient.Quit(); quitErr != nil {
		slog.Debug("smtp quit returned non-fatal warning", "err", quitErr)
	}
	return nil
}

func dialAndHandshakeSMTPClient(ctx context.Context, cfg smtpConfigView) (*smtp.Client, error) {
	host := strings.TrimSpace(cfg.Host)
	port := cfg.Port
	if port == 0 {
		port = 587
	}
	if !isAllowedSubmissionSMTPPort(port) {
		return nil, apperr.BadRequest("SMTP 端口仅允许标准邮件提交端口（25, 465, 587, 2525）")
	}
	rawConn, err := security.DialSafeOutboundTCP(ctx, host, port, 8*time.Second)
	if err != nil {
		return nil, apperr.BadRequest("SMTP 连接失败: " + err.Error())
	}
	var smtpClient *smtp.Client
	if port == 465 {
		tlsConn := tls.Client(rawConn, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
		smtpClient, err = smtp.NewClient(tlsConn, host)
	} else {
		smtpClient, err = smtp.NewClient(rawConn, host)
	}
	if err != nil {
		if closeErr := rawConn.Close(); closeErr != nil {
			slog.Debug("close raw smtp conn failed", "err", closeErr)
		}
		return nil, apperr.BadRequest("SMTP 握手失败: " + err.Error())
	}
	if err := upgradeAndAuthSMTPClient(smtpClient, cfg, host, port); err != nil {
		if closeErr := smtpClient.Close(); closeErr != nil {
			slog.Debug("close failed smtp client warning", "err", closeErr)
		}
		return nil, err
	}
	return smtpClient, nil
}

func upgradeAndAuthSMTPClient(smtpClient *smtp.Client, cfg smtpConfigView, host string, port int) error {
	if cfg.UseTLS && port != 465 {
		hasStartTLS, _ := smtpClient.Extension("STARTTLS")
		if !hasStartTLS {
			return apperr.BadRequest("SMTP 服务端不支持 STARTTLS 加密升级，拒绝降级为明文连接")
		}
		tlsCfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
		if err := smtpClient.StartTLS(tlsCfg); err != nil {
			return apperr.BadRequest("SMTP STARTTLS 升级失败: " + err.Error())
		}
	}
	user := strings.TrimSpace(cfg.Username)
	if user != "" && cfg.Password != "" {
		if hasAuth, _ := smtpClient.Extension("AUTH"); hasAuth {
			authMechanism := smtp.PlainAuth("", user, cfg.Password, host)
			if err := smtpClient.Auth(authMechanism); err != nil {
				return apperr.BadRequest("SMTP 认证失败: " + err.Error())
			}
		}
	}
	return nil
}

func buildRFC5322PlainMail(pureFrom string, pureTo string, subject string, bodyText string) []byte {
	cleanSubj := strings.TrimSpace(subject)
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("From: <%s>\r\n", pureFrom))
	sb.WriteString(fmt.Sprintf("To: <%s>\r\n", pureTo))
	sb.WriteString(fmt.Sprintf("Subject: %s\r\n", cleanSubj))
	sb.WriteString(fmt.Sprintf("Date: %s\r\n", time.Now().UTC().Format(time.RFC1123Z)))
	sb.WriteString("MIME-Version: 1.0\r\n")
	sb.WriteString("Content-Type: text/plain; charset=UTF-8\r\n\r\n")
	sb.WriteString(bodyText)
	sb.WriteString("\r\n")
	return []byte(sb.String())
}
