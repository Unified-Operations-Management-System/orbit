package simdomain

import (
	"bytes"
	"encoding/json"
	"strings"
)

// Diagnostic is one structured diagnostic object, as returned in
// VerificationResult.errors (U8 breaking change: errors were strings
// before U8) and parsed from the CLI's --diagnostics-json stderr lines.
// BlockID is present only when the producer knows the offending block.
type Diagnostic struct {
	Severity string  `json:"severity"`
	Path     string  `json:"path"`
	Message  string  `json:"message"`
	BlockID  *string `json:"blockId,omitempty"`
}

// ParseDiagnostics extracts structured diagnostic objects from CLI
// stderr text. Each non-empty line that decodes (strictly: only the
// four known keys) as a Diagnostic with a supported severity and
// non-empty path and message is collected; other lines (human
// summaries such as "Schematic parsed: ...") are ignored. The second
// result reports whether at least one diagnostic was found.
func ParseDiagnostics(stderr string) ([]Diagnostic, bool) {
	var diagnostics []Diagnostic
	for _, line := range strings.Split(stderr, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || !strings.HasPrefix(line, "{") {
			continue
		}
		var diagnostic Diagnostic
		decoder := json.NewDecoder(bytes.NewReader([]byte(line)))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&diagnostic); err != nil {
			continue
		}
		switch diagnostic.Severity {
		case "error", "warning", "info":
		default:
			continue
		}
		if diagnostic.Path == "" || diagnostic.Message == "" {
			continue
		}
		if diagnostic.BlockID != nil && *diagnostic.BlockID == "" {
			continue
		}
		diagnostics = append(diagnostics, diagnostic)
	}
	return diagnostics, len(diagnostics) > 0
}

// FallbackDiagnostics converts unstructured legacy stderr lines (human
// "error: ..." lines from an older CLI) into diagnostic objects with
// path "$". Used only for CLI exit-1 (verification) failures when no
// structured lines were parsed, so a structured-errors response is
// always well-formed; exit-2 failures without structured lines remain
// 500s at the HTTP layer.
func FallbackDiagnostics(stderr string) []Diagnostic {
	var diagnostics []Diagnostic
	for _, line := range strings.Split(stderr, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		line = strings.TrimPrefix(line, "error: ")
		line = strings.TrimPrefix(line, "warning: ")
		diagnostics = append(diagnostics, Diagnostic{
			Severity: "error",
			Path:     "$",
			Message:  line,
		})
	}
	if len(diagnostics) == 0 {
		diagnostics = append(diagnostics, Diagnostic{
			Severity: "error",
			Path:     "$",
			Message:  "verification failed",
		})
	}
	return diagnostics
}

// DiagnosticsFromStderr returns the structured diagnostics parsed from
// CLI stderr, falling back to converting legacy human error lines.
func DiagnosticsFromStderr(stderr string) []Diagnostic {
	if diagnostics, ok := ParseDiagnostics(stderr); ok {
		return diagnostics
	}
	return FallbackDiagnostics(stderr)
}
