// Package simrunner (cli_runner.go portion) executes the simulator CLI as a subprocess and
// parses/validates its NDJSON event stream. It mirrors the rough shape
// of Orbit's simrunner: an exported CLIRunner constructed with the CLI path
// and a timeout, owning the output caps and the (pure) pre-flight size
// estimate, which budgets against the same output cap the CLIRunner
// enforces while streaming.
package simrunner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// MaxOutputBytes caps simulator stdout (16 MiB).
const MaxOutputBytes = 16 << 20

// maxErrorBytes caps simulator stderr. Diagnostic lines can be long
// (they embed schematic names/messages), and a truncated first line
// would silently degrade structured diagnostics; 1 MiB per execution
// is bounded by maxConcurrentRuns below.
const maxErrorBytes = 1 << 20

// maxConcurrentRuns bounds simultaneous CLI executions. Each run can
// hold up to MaxOutputBytes of stdout (plus a parsed copy) for up to
// the configured timeout, so unbounded parallelism from concurrent
// request handlers could exhaust host CPU/memory.
const maxConcurrentRuns = 2

// ErrOutputTooLarge reports that simulator output exceeded MaxOutputBytes.
var ErrOutputTooLarge = fmt.Errorf("simulator output exceeded the %d MiB limit", MaxOutputBytes>>20)

// ErrTimeout reports that a CLI execution exceeded the runner timeout.
var ErrTimeout = errors.New("simulator CLI exceeded the run time limit")

// CLIRunner executes the simulator CLI (--layout-stdin for runs, plus
// --verify for verification, and --diagnostics-json on both so stderr
// diagnostics arrive as structured JSON lines) with a timeout and
// capped output buffers.
type CLIRunner struct {
	cliPath string
	timeout time.Duration
	slots   chan struct{}
}

// NewCLIRunner constructs a CLIRunner for the simulator CLI at cliPath.
// An empty cliPath yields an unconfigured CLIRunner (Configured() == false).
func NewCLIRunner(cliPath string, timeout time.Duration) *CLIRunner {
	return &CLIRunner{cliPath: cliPath, timeout: timeout, slots: make(chan struct{}, maxConcurrentRuns)}
}

// acquire takes a concurrency slot, blocking until one frees or the
// caller's context is done (client disconnect cancels the wait).
func (r *CLIRunner) acquire(ctx context.Context) (func(), error) {
	select {
	case r.slots <- struct{}{}:
		return func() { <-r.slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Configured reports whether a CLI path was supplied.
func (r *CLIRunner) Configured() bool {
	return r != nil && r.cliPath != ""
}

type cappedBuffer struct {
	buffer   bytes.Buffer
	limit    int
	exceeded bool
	onLimit  func()
}

func (b *cappedBuffer) Write(data []byte) (int, error) {
	remaining := b.limit - b.buffer.Len()
	if remaining <= 0 {
		b.exceeded = true
		if b.onLimit != nil {
			b.onLimit()
		}
		return len(data), nil
	}
	if len(data) > remaining {
		_, _ = b.buffer.Write(data[:remaining])
		b.exceeded = true
		if b.onLimit != nil {
			b.onLimit()
		}
		return len(data), nil
	}
	return b.buffer.Write(data)
}

func (r *CLIRunner) Execute(parent context.Context, payload []byte) ([]json.RawMessage, string, error) {
	release, err := r.acquire(parent)
	if err != nil {
		return nil, "", err
	}
	defer release()

	ctx, cancel := context.WithTimeout(parent, r.timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, r.cliPath, "--layout-stdin", "--diagnostics-json")
	cmd.Stdin = bytes.NewReader(payload)
	output := &cappedBuffer{limit: MaxOutputBytes, onLimit: cancel}
	stderr := &cappedBuffer{limit: maxErrorBytes}
	cmd.Stdout = output
	cmd.Stderr = stderr
	err = cmd.Run()
	errorOutput := strings.TrimSpace(stderr.buffer.String())

	if output.exceeded {
		return nil, errorOutput, ErrOutputTooLarge
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, errorOutput, fmt.Errorf("%w: simulator CLI exceeded the %s run limit", ErrTimeout, r.timeout)
	}
	if err != nil {
		return nil, errorOutput, err
	}

	events, err := ParseEventStream(output.buffer.Bytes())
	if err != nil {
		return nil, errorOutput, err
	}
	return events, errorOutput, nil
}

func (r *CLIRunner) ExecuteVerification(parent context.Context, payload []byte) (string, string, error) {
	release, err := r.acquire(parent)
	if err != nil {
		return "", "", err
	}
	defer release()

	ctx, cancel := context.WithTimeout(parent, r.timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, r.cliPath, "--verify", "--layout-stdin", "--diagnostics-json")
	cmd.Stdin = bytes.NewReader(payload)
	output := &cappedBuffer{limit: MaxOutputBytes, onLimit: cancel}
	stderr := &cappedBuffer{limit: maxErrorBytes}
	cmd.Stdout = output
	cmd.Stderr = stderr
	err = cmd.Run()
	errorOutput := strings.TrimSpace(stderr.buffer.String())

	if output.exceeded {
		return "", errorOutput, fmt.Errorf("%w: verification output exceeded the %d MiB limit", ErrOutputTooLarge, MaxOutputBytes>>20)
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return "", errorOutput, fmt.Errorf("%w: verifier CLI exceeded the %s verification limit", ErrTimeout, r.timeout)
	}
	if err != nil {
		return "", errorOutput, err
	}
	return strings.TrimSpace(output.buffer.String()), errorOutput, nil
}
