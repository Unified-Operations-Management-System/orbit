package simrunner

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeCLI writes a shell script that records its stdin to stdinFile and
// its arguments to argsFile, then prints the given NDJSON lines.
func fakeCLI(t *testing.T, stdoutLines ...string) (cliPath, stdinFile, argsFile string) {
	t.Helper()
	dir := t.TempDir()
	stdinFile = filepath.Join(dir, "stdin.json")
	argsFile = filepath.Join(dir, "args.txt")
	cliPath = filepath.Join(dir, "fake_cli.sh")
	script := "#!/bin/sh\n" +
		"printf '%s' \"$*\" > " + argsFile + "\n" +
		"cat > " + stdinFile + "\n" +
		"printf '%s\\n' " + strings.Join(quotedLines(stdoutLines), " ") + "\n"
	if err := os.WriteFile(cliPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return cliPath, stdinFile, argsFile
}

func quotedLines(lines []string) []string {
	out := make([]string, len(lines))
	for i, l := range lines {
		out[i] = "'" + strings.ReplaceAll(l, "'", "'\\''") + "'"
	}
	return out
}

func TestCLIRunnerExecuteForwardsPayloadAndParsesEvents(t *testing.T) {
	cliPath, stdinFile, argsFile := fakeCLI(t,
		`{"seq":0,"time":0,"type":"order_released","payload":{"order":"o1","product":"widget","quantity":1}}`,
		`{"seq":1,"time":1,"type":"stock_changed","payload":{"buffer":"b1","item":"widget","delta":1,"level":1}}`,
	)
	runner := NewCLIRunner(cliPath, 5*time.Second)
	if !runner.Configured() {
		t.Fatal("runner with a CLI path must report Configured")
	}

	payload := []byte(`{"schematic":{"schemaVersion":"1.0"}}`)
	events, stderr, err := runner.Execute(context.Background(), payload)
	if err != nil {
		t.Fatalf("Execute: %v (stderr %q)", err, stderr)
	}
	if len(events) != 2 {
		t.Fatalf("expected 2 events, got %d: %s", len(events), events)
	}
	gotStdin, err := os.ReadFile(stdinFile)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotStdin) != string(payload) {
		t.Fatalf("CLI stdin = %q, want payload %q", gotStdin, payload)
	}
	gotArgs, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(gotArgs), "--layout-stdin") || !strings.Contains(string(gotArgs), "--diagnostics-json") {
		t.Fatalf("CLI args = %q, want --layout-stdin --diagnostics-json", gotArgs)
	}
}

func TestCLIRunnerBoundsConcurrency(t *testing.T) {
	dir := t.TempDir()
	cliPath := filepath.Join(dir, "sleep_cli.sh")
	script := "#!/bin/sh\ncat > /dev/null\nsleep 2\n" +
		`printf '%s\n' '{"seq":0,"time":0,"type":"order_released","payload":{"order":"o1","product":"widget","quantity":1}}'` + "\n"
	if err := os.WriteFile(cliPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	runner := NewCLIRunner(cliPath, 30*time.Second)
	payload := []byte(`{"schematic":{}}`)

	results := make(chan error, maxConcurrentRuns)
	for i := 0; i < maxConcurrentRuns; i++ {
		go func() {
			_, _, err := runner.Execute(context.Background(), payload)
			results <- err
		}()
	}
	// Give the two slot-holding executions time to start.
	time.Sleep(300 * time.Millisecond)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, _, err := runner.Execute(ctx, payload); err == nil {
		t.Fatal("third concurrent Execute should block on the semaphore and fail with its context, not run")
	}
	if elapsed := time.Since(start); elapsed > 1500*time.Millisecond {
		t.Fatalf("third Execute took %s to fail; semaphore wait did not honour context", elapsed)
	}

	for i := 0; i < maxConcurrentRuns; i++ {
		if err := <-results; err != nil {
			t.Fatalf("slot-holding Execute %d: %v", i, err)
		}
	}
}

func TestCLIRunnerUnconfigured(t *testing.T) {
	if NewCLIRunner("", time.Second).Configured() {
		t.Fatal("empty CLI path must be unconfigured")
	}
}
