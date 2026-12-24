package api

import (
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"github.com/klauspost/compress/gzip"
)

const minGzipLength = 1024

var gzipWriterPool = sync.Pool{
	New: func() any {
		// Level 3 balances fast dynamic JSON compression with strong ratio over narrow links.
		w, _ := gzip.NewWriterLevel(io.Discard, 3)
		return w
	},
}

// withGzip streams gzip-compressed responses for compressible GET payloads so
// multi-megabyte session endpoints do not saturate narrow SSH tunnels or links.
func withGzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if (r.Method != http.MethodGet && r.Method != http.MethodHead) || r.Header.Get("Upgrade") != "" {
			next.ServeHTTP(w, r)
			return
		}
		addVaryHeader(w.Header(), "Accept-Encoding")
		if r.Method == http.MethodHead || r.Header.Get("Range") != "" || !acceptsGzip(r.Header.Values("Accept-Encoding")) {
			next.ServeHTTP(w, r)
			return
		}

		grw := &gzipResponseWriter{ResponseWriter: w}
		panicked := true
		defer func() {
			grw.finish(!panicked)
		}()
		next.ServeHTTP(grw, r)
		panicked = false
	})
}

func addVaryHeader(headers http.Header, value string) {
	for _, existing := range headers.Values("Vary") {
		for _, token := range strings.Split(existing, ",") {
			if strings.EqualFold(strings.TrimSpace(token), value) {
				return
			}
		}
	}
	headers.Add("Vary", value)
}

func hasContentEncoding(headers http.Header) bool {
	for _, value := range headers.Values("Content-Encoding") {
		if strings.TrimSpace(value) != "" {
			return true
		}
	}
	return false
}

// parseQValue matches RFC 9110 §12.4.2: ("0" ["." 0*3DIGIT]) / ("1" ["." 0*3("0")]).
func parseQValue(raw string) (float64, bool) {
	if raw == "" {
		return 0, false
	}
	if raw[0] == '0' {
		if len(raw) == 1 {
			return 0, true
		}
		if raw[1] != '.' || len(raw) > 5 {
			return 0, false
		}
		for i := 2; i < len(raw); i++ {
			if raw[i] < '0' || raw[i] > '9' {
				return 0, false
			}
		}
	} else if raw[0] == '1' {
		if len(raw) == 1 {
			return 1, true
		}
		if raw[1] != '.' || len(raw) > 5 {
			return 0, false
		}
		for i := 2; i < len(raw); i++ {
			if raw[i] != '0' {
				return 0, false
			}
		}
	} else {
		return 0, false
	}
	q, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return 0, false
	}
	return q, true
}

func acceptsGzip(values []string) bool {
	accepted := false
	for _, raw := range values {
		for _, part := range strings.Split(raw, ",") {
			item := strings.TrimSpace(part)
			if item == "" {
				continue
			}
			segments := strings.Split(item, ";")
			if !strings.EqualFold(strings.TrimSpace(segments[0]), "gzip") {
				continue
			}
			q := 1.0
			sawQ := false
			for _, param := range segments[1:] {
				kv := strings.SplitN(strings.TrimSpace(param), "=", 2)
				if len(kv) != 2 || !strings.EqualFold(strings.TrimSpace(kv[0]), "q") {
					continue
				}
				if sawQ {
					return false
				}
				parsed, ok := parseQValue(strings.TrimSpace(kv[1]))
				if !ok {
					return false
				}
				sawQ = true
				q = parsed
			}
			if q == 0 {
				return false
			}
			accepted = true
		}
	}
	return accepted
}

func isCompressibleContentType(contentType string) bool {
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return false
	}
	if mediaType == "text/event-stream" {
		return false
	}
	if strings.HasPrefix(mediaType, "text/") {
		return true
	}
	switch mediaType {
	case "application/json",
		"application/javascript",
		"application/ecmascript",
		"application/xml",
		"application/xhtml+xml",
		"image/svg+xml":
		return true
	}
	return strings.HasSuffix(mediaType, "+json") || strings.HasSuffix(mediaType, "+xml")
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	buf         []byte
	buffering   bool
	decided     bool
	wroteHeader bool
	status      int
}

func (w *gzipResponseWriter) WriteHeader(status int) {
	if w.wroteHeader || w.buffering {
		return
	}
	// Preserve 1xx informational responses without locking in compression state.
	if status >= 100 && status < 200 {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	w.status = status
	w.decideOnHeader(status)
}

func (w *gzipResponseWriter) decideOnHeader(status int) {
	if w.decided {
		return
	}
	w.decided = true
	if status == http.StatusNoContent || status == http.StatusResetContent || status == http.StatusNotModified || status == http.StatusPartialContent || status < 200 {
		w.commitPlain(status)
		return
	}
	headers := w.Header()
	if hasContentEncoding(headers) {
		w.commitPlain(status)
		return
	}
	if cl := strings.TrimSpace(headers.Get("Content-Length")); cl != "" {
		n, err := strconv.ParseInt(cl, 10, 64)
		if err == nil && n < minGzipLength {
			w.commitPlain(status)
			return
		}
		if err == nil && n >= minGzipLength {
			if isCompressibleContentType(headers.Get("Content-Type")) {
				w.startGzip(status)
				return
			}
			w.commitPlain(status)
			return
		}
	}
	// When Content-Length is unknown (e.g. json.NewEncoder), buffer up to
	// minGzipLength so small API responses stay uncompressed.
	if _, hasCT := headers["Content-Type"]; hasCT {
		if !isCompressibleContentType(headers.Get("Content-Type")) {
			w.commitPlain(status)
			return
		}
	}
	w.buffering = true
}

func (w *gzipResponseWriter) commitPlain(status int) {
	if w.wroteHeader {
		return
	}
	w.buffering = false
	w.wroteHeader = true
	w.ResponseWriter.WriteHeader(status)
}

func (w *gzipResponseWriter) startGzip(status int) {
	headers := w.Header()
	headers.Del("Content-Length")
	headers.Del("Accept-Ranges")
	if etag := headers.Get("ETag"); etag != "" && !strings.HasPrefix(etag, "W/") {
		headers.Set("ETag", "W/"+etag)
	}
	headers.Set("Content-Encoding", "gzip")
	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(w.ResponseWriter)
	w.gz = gz
	w.buffering = false
	w.wroteHeader = true
	w.ResponseWriter.WriteHeader(status)
}

func (w *gzipResponseWriter) flushBufferPlain() error {
	if !w.buffering {
		return nil
	}
	status := w.status
	if status == 0 {
		status = http.StatusOK
	}
	w.commitPlain(status)
	if len(w.buf) == 0 {
		return nil
	}
	data := w.buf
	w.buf = nil
	_, err := w.ResponseWriter.Write(data)
	return err
}

func (w *gzipResponseWriter) Write(p []byte) (int, error) {
	if !w.decided {
		w.status = http.StatusOK
		headers := w.Header()
		if _, hasCT := headers["Content-Type"]; !hasCT && len(p) > 0 {
			headers.Set("Content-Type", http.DetectContentType(p))
		}
		w.decideOnHeader(http.StatusOK)
	}
	if w.buffering {
		headers := w.Header()
		if _, hasCT := headers["Content-Type"]; !hasCT && len(p) > 0 {
			headers.Set("Content-Type", http.DetectContentType(p))
		}
		if _, hasCT := headers["Content-Type"]; hasCT && !isCompressibleContentType(headers.Get("Content-Type")) {
			if err := w.flushBufferPlain(); err != nil {
				return 0, err
			}
			return w.ResponseWriter.Write(p)
		}
		if len(w.buf)+len(p) < minGzipLength {
			w.buf = append(w.buf, p...)
			return len(p), nil
		}
		status := w.status
		if status == 0 {
			status = http.StatusOK
		}
		w.startGzip(status)
		if len(w.buf) > 0 {
			pending := w.buf
			w.buf = nil
			if _, err := w.gz.Write(pending); err != nil {
				return 0, err
			}
		}
		return w.gz.Write(p)
	}
	if w.gz != nil {
		return w.gz.Write(p)
	}
	return w.ResponseWriter.Write(p)
}

func (w *gzipResponseWriter) Flush() {
	if !w.wroteHeader {
		if !w.decided {
			w.decided = true
			w.status = http.StatusOK
			w.commitPlain(http.StatusOK)
		} else if w.buffering {
			_ = w.flushBufferPlain()
		}
	}
	if w.gz != nil {
		_ = w.gz.Flush()
	}
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (w *gzipResponseWriter) finish(normal bool) {
	if normal && w.buffering {
		_ = w.flushBufferPlain()
	}
	w.buf = nil
	if w.gz == nil {
		return
	}
	gz := w.gz
	w.gz = nil
	if normal {
		_ = gz.Close()
	}
	// Reset to Discard so the pooled writer does not retain the ResponseWriter.
	gz.Reset(io.Discard)
	gzipWriterPool.Put(gz)
}
