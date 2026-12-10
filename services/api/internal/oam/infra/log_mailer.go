package infra

import (
	"context"
	"log/slog"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// LogMailer is a Mailer that logs instead of sending. It stands in until an
// email provider is wired up.
type LogMailer struct {
	log       *slog.Logger
	showToken bool
}

var _ app.Mailer = (*LogMailer)(nil)

// NewLogMailer wraps l. showToken should be true only in development; a
// production log must not contain a usable invitation token.
func NewLogMailer(l *slog.Logger, showToken bool) *LogMailer {
	return &LogMailer{log: l, showToken: showToken}
}

// SendInvite logs the invitation at Info level. The token stands in for the
// invitation link until an email provider is wired up.
func (m *LogMailer) SendInvite(ctx context.Context, member domain.Member, token string) error {
	tokenValue := "[redacted]"
	if m.showToken {
		tokenValue = token
	}
	m.log.InfoContext(ctx, "invitation email (not sent: no provider yet)",
		"member_id", member.ID,
		"email", member.Email,
		"expires_at", member.ExpiresAt,
		"invite_token", tokenValue,
	)
	return nil
}
