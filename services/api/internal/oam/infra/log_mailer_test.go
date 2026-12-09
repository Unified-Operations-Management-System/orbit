package infra_test

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
)

func TestLogMailerSendInvite(t *testing.T) {
	var buf bytes.Buffer
	mailer := infra.NewLogMailer(slog.New(slog.NewTextHandler(&buf, nil)), true)
	err := mailer.SendInvite(context.Background(), domain.Member{
		ID: "m-1", Email: "alex@example.com",
	}, "token")
	if err != nil {
		t.Fatalf("SendInvite: %v", err)
	}
	if !strings.Contains(buf.String(), "invite_token=token") {
		t.Fatalf("dev mailer should log the token, got %q", buf.String())
	}
}

func TestLogMailerRedactsInviteToken(t *testing.T) {
	var buf bytes.Buffer
	mailer := infra.NewLogMailer(slog.New(slog.NewTextHandler(&buf, nil)), false)
	err := mailer.SendInvite(context.Background(), domain.Member{
		ID: "m-1", Email: "alex@example.com",
	}, "secret-token")
	if err != nil {
		t.Fatalf("SendInvite: %v", err)
	}
	if strings.Contains(buf.String(), "secret-token") {
		t.Fatalf("production mailer leaked the invite token: %q", buf.String())
	}
	if !strings.Contains(buf.String(), "invite_token=[redacted]") {
		t.Fatalf("production mailer should mark the token redacted, got %q", buf.String())
	}
}
