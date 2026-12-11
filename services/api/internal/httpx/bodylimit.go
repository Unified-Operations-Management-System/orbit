package httpx

import (
	"bytes"
	"io"
	"net/http"
)

// MaxRequestBodyBytes caps request bodies at 1 MiB for every route, including
// unauthenticated ones such as sign-in. It is sized above the largest
// legitimate JSON payload the API accepts; a deployment that needs bigger
// payloads must raise this constant.
const MaxRequestBodyBytes int64 = 1 << 20

// LimitBody buffers the request body (at most MaxRequestBodyBytes) ahead of
// the handlers and the OpenAPI validator, so an oversized or hostile body
// never reaches them. A body over the cap is rejected with a 413 problem
// response and the next handler is not called.
func LimitBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body == nil {
			next.ServeHTTP(w, r)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, MaxRequestBodyBytes+1))
		_ = r.Body.Close()
		if err != nil {
			WriteProblem(w, http.StatusBadRequest, "could not read request body", nil)
			return
		}
		if int64(len(body)) > MaxRequestBodyBytes {
			WriteProblem(w, http.StatusRequestEntityTooLarge, "request body too large", nil)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
		r.GetBody = func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(body)), nil
		}
		next.ServeHTTP(w, r)
	})
}
