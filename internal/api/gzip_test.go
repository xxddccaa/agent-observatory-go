package api

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/agent-observatory/agent-observatory-go/internal/webui"
)

func gunzip(t *testing.T, data []byte) string {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("gzip.NewReader() error = %v", err)
	}
	defer func() { _ = r.Close() }()
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatalf("io.ReadAll(gzip) error = %v", err)
	}
	return string(out)
}

func TestWithGzipCompressesLargeJSONAndStaticAssets(t *testing.T) {
	payload := `{"items":[` + strings.Repeat(`"agent-observatory-sample-entry",`, 200) + `"end"]}`
	handler := withGzip(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("ETag", `"abc123"`)
		w.Header().Set("Accept-Ranges", "bytes")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, payload)
	}))

	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/api/sessions/x/messages", nil)
	req.Header.Set("Accept-Encoding", "br, gzip;q=0.8")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", got)
	}
	if got := rec.Header().Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
		t.Fatalf("Vary = %q, want Accept-Encoding", got)
	}
	if got := rec.Header().Get("Content-Length"); got != "" {
		t.Fatalf("Content-Length = %q, want empty", got)
	}
	if got := rec.Header().Get("Accept-Ranges"); got != "" {
		t.Fatalf("Accept-Ranges = %q, want empty", got)
	}
	if got := rec.Header().Get("ETag"); got != `W/"abc123"` {
		t.Fatalf("ETag = %q, want weak ETag", got)
	}
	if rec.Body.Len() >= len(payload)/2 {
		t.Fatalf("compressed len %d not significantly smaller than %d", rec.Body.Len(), len(payload))
	}
	if got := gunzip(t, rec.Body.Bytes()); got != payload {
		t.Fatalf("round-trip payload mismatch")
	}
}

func TestWithGzipKeepsWeakETagAndSniffsWithoutWriteHeader(t *testing.T) {
	largeHTML := "<!doctype html><html><body>" + strings.Repeat("<p>hello</p>", 120) + "</body></html>"
	handler := withGzip(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("ETag", `W/"weak"`)
		_, _ = io.WriteString(w, largeHTML)
	}))

	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/page", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected sniffed HTML to be gzipped")
	}
	if got := rec.Header().Get("ETag"); got != `W/"weak"` {
		t.Fatalf("ETag = %q, want W/\"weak\"", got)
	}
	if got := gunzip(t, rec.Body.Bytes()); got != largeHTML {
		t.Fatalf("decompressed HTML mismatch")
	}
}

func TestWithGzipSkipConditions(t *testing.T) {
	largeText := strings.Repeat("hello world ", 200)

	cases := []struct {
		name           string
		method         string
		acceptEncoding string
		reqHeaders     map[string]string
		handler        http.HandlerFunc
		wantVary       bool
		wantBody       string
	}{
		{
			name:           "no accept-encoding",
			method:         http.MethodGet,
			acceptEncoding: "",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/plain")
				_, _ = io.WriteString(w, largeText)
			},
			wantVary: true,
			wantBody: largeText,
		},
		{
			name:           "gzip explicitly disabled q=0",
			method:         http.MethodGet,
			acceptEncoding: "gzip;q=0, identity",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/plain")
				_, _ = io.WriteString(w, largeText)
			},
			wantVary: true,
			wantBody: largeText,
		},
		{
			name:           "HEAD request keeps Vary",
			method:         http.MethodHead,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/plain")
				w.WriteHeader(http.StatusOK)
			},
			wantVary: true,
		},
		{
			name:           "range request keeps Vary",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			reqHeaders:     map[string]string{"Range": "bytes=0-99"},
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/plain")
				w.WriteHeader(http.StatusPartialContent)
				_, _ = io.WriteString(w, largeText[:100])
			},
			wantVary: true,
			wantBody: largeText[:100],
		},
		{
			name:           "upgrade request",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			reqHeaders:     map[string]string{"Upgrade": "websocket"},
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/plain")
				_, _ = io.WriteString(w, largeText)
			},
		},
		{
			name:           "binary content type",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "image/png")
				_, _ = io.WriteString(w, largeText)
			},
			wantVary: true,
		},
		{
			name:           "SSE event stream",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, largeText)
			},
			wantVary: true,
		},
		{
			name:           "explicit nil Content-Type disables sniffing",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header()["Content-Type"] = nil
				_, _ = io.WriteString(w, largeText)
			},
			wantVary: true,
			wantBody: largeText,
		},
		{
			name:           "already encoded with leading empty header value",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header()["Content-Encoding"] = []string{"", "br"}
				_, _ = io.WriteString(w, largeText)
			},
			wantVary: true,
		},
		{
			name:           "small known content-length",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Content-Length", "11")
				_, _ = io.WriteString(w, `{"ok":true}`)
			},
			wantVary: true,
			wantBody: `{"ok":true}`,
		},
		{
			name:           "small unknown content-length buffered below threshold",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				_, _ = io.WriteString(w, `{"ok":true}`)
			},
			wantVary: true,
			wantBody: `{"ok":true}`,
		},
		{
			name:           "empty 200 with json content-type",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
			},
			wantVary: true,
		},
		{
			name:           "204 no content",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNoContent)
			},
			wantVary: true,
		},
		{
			name:           "205 reset content",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusResetContent)
			},
			wantVary: true,
		},
		{
			name:           "304 not modified",
			method:         http.MethodGet,
			acceptEncoding: "gzip",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNotModified)
			},
			wantVary: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "http://127.0.0.1:8125/test", nil)
			if tc.acceptEncoding != "" {
				req.Header.Set("Accept-Encoding", tc.acceptEncoding)
			}
			for k, v := range tc.reqHeaders {
				req.Header.Set(k, v)
			}
			rec := httptest.NewRecorder()
			withGzip(tc.handler).ServeHTTP(rec, req)
			if got := rec.Header().Get("Content-Encoding"); got == "gzip" {
				t.Fatalf("unexpected gzip Content-Encoding for %s", tc.name)
			}
			if tc.wantVary && !strings.Contains(rec.Header().Get("Vary"), "Accept-Encoding") {
				t.Fatalf("expected Vary: Accept-Encoding for %s, got %q", tc.name, rec.Header().Get("Vary"))
			}
			if tc.wantBody != "" && rec.Body.String() != tc.wantBody {
				t.Fatalf("body = %q, want %q", rec.Body.String(), tc.wantBody)
			}
		})
	}
}

func TestWithGzipFlushAndInformationalAndPanic(t *testing.T) {
	// Real net/http server catches header-commit ordering bugs ResponseRecorder hides.
	mux := http.NewServeMux()
	mux.HandleFunc("GET /flush-early", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.(http.Flusher).Flush()
		_, _ = io.WriteString(w, strings.Repeat(`{"a":1}`, 300))
	})
	mux.HandleFunc("GET /flush-while-buffering", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"part":1}`)
		w.(http.Flusher).Flush()
		_, _ = io.WriteString(w, strings.Repeat(`x`, 1500))
	})
	mux.HandleFunc("GET /early-hints", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusEarlyHints)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"data":"`+strings.Repeat("a", 2000)+`"}`)
	})
	ts := httptest.NewServer(withGzip(mux))
	defer ts.Close()

	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	for _, path := range []string{"/flush-early", "/flush-while-buffering"} {
		req, _ := http.NewRequest(http.MethodGet, ts.URL+path, nil)
		req.Header.Set("Accept-Encoding", "gzip")
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s error = %v", path, err)
		}
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.Header.Get("Content-Encoding") == "gzip" {
			t.Fatalf("%s unexpectedly set gzip after early Flush", path)
		}
		if len(body) < 1500 {
			t.Fatalf("%s truncated body len=%d", path, len(body))
		}
	}

	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/early-hints", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("early-hints error = %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.Header.Get("Content-Encoding") != "gzip" {
		t.Fatalf("early-hints final response was not gzipped")
	}
	if !strings.Contains(gunzip(t, body), strings.Repeat("a", 200)) {
		t.Fatalf("early-hints decompressed body mismatch")
	}

	// Panic mid-gzip must not append a valid trailer and must keep pool reusable.
	rec := httptest.NewRecorder()
	panicReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/p", nil)
	panicReq.Header.Set("Accept-Encoding", "gzip")
	func() {
		defer func() { _ = recover() }()
		withGzip(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/plain")
			_, _ = io.WriteString(w, strings.Repeat("boom ", 400))
			panic("abort")
		})).ServeHTTP(rec, panicReq)
	}()
	if gr, err := gzip.NewReader(bytes.NewReader(rec.Body.Bytes())); err == nil {
		_, readErr := io.ReadAll(gr)
		_ = gr.Close()
		if readErr == nil {
			t.Fatal("panicked gzip stream unexpectedly had a valid EOF trailer")
		}
	}
	// Verify Unwrap exposes the underlying ResponseWriter for ResponseController.
	inner := httptest.NewRecorder()
	grw := &gzipResponseWriter{ResponseWriter: inner}
	if grw.Unwrap() != inner {
		t.Fatal("Unwrap did not return underlying ResponseWriter")
	}
}

func TestServerGzipIntegrationAndConcurrency(t *testing.T) {
	srv := newTestServer(t)

	// Small JSON (/api/meta) stays uncompressed under minGzipLength.
	metaReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/api/meta", nil)
	metaReq.Header.Set("Accept-Encoding", "gzip")
	metaRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(metaRec, metaReq)
	if metaRec.Code != http.StatusOK || metaRec.Header().Get("Content-Encoding") == "gzip" {
		t.Fatalf("small /api/meta code=%d encoding=%q", metaRec.Code, metaRec.Header().Get("Content-Encoding"))
	}

	// Small index.html (<1 KiB) stays uncompressed.
	indexReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/", nil)
	indexReq.Header.Set("Accept-Encoding", "gzip")
	indexRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(indexRec, indexReq)
	if indexRec.Code != http.StatusOK || indexRec.Header().Get("Content-Encoding") == "gzip" {
		t.Fatalf("small index.html code=%d encoding=%q", indexRec.Code, indexRec.Header().Get("Content-Encoding"))
	}

	// Find a large embedded JS asset (>1 KiB) and verify gzip + Range bypass.
	webFS, err := webui.FS()
	if err != nil {
		t.Fatal(err)
	}
	entries, err := fs.ReadDir(webFS, "assets")
	if err != nil {
		t.Fatal(err)
	}
	var largeAsset string
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".js") {
			if info, err := entry.Info(); err == nil && info.Size() >= minGzipLength {
				largeAsset = "/assets/" + entry.Name()
				break
			}
		}
	}
	if largeAsset == "" {
		t.Fatal("no large embedded JS asset found")
	}

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125"+largeAsset, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
				t.Errorf("asset %s code=%d encoding=%q", largeAsset, rec.Code, rec.Header().Get("Content-Encoding"))
				return
			}
			if rec.Header().Get("Accept-Ranges") != "" {
				t.Errorf("asset %s leaked Accept-Ranges", largeAsset)
			}
			_ = gunzip(t, rec.Body.Bytes())
		}()
	}
	wg.Wait()

	rangeReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125"+largeAsset, nil)
	rangeReq.Header.Set("Accept-Encoding", "gzip")
	rangeReq.Header.Set("Range", "bytes=0-31")
	rangeRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rangeRec, rangeReq)
	if rangeRec.Code != http.StatusPartialContent || rangeRec.Header().Get("Content-Encoding") == "gzip" {
		t.Fatalf("range request code=%d encoding=%q", rangeRec.Code, rangeRec.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(rangeRec.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("range request missing Vary: Accept-Encoding")
	}
}

func TestAcceptsGzipHeaderParsing(t *testing.T) {
	accepted := [][]string{
		{"gzip"},
		{"GZIP"},
		{"deflate, br, gzip;q=0.5"},
		{"gzip;q=1.000"},
		{"deflate", "gzip;q=0.1"},
	}
	for _, h := range accepted {
		if !acceptsGzip(h) {
			t.Errorf("expected %v to be accepted", h)
		}
	}

	rejected := [][]string{
		{"gzip;q=0"},
		{"gzip;q=0.000"},
		{"gzip;q=0, gzip;q=1"},
		{"gzip;q=1, gzip;q=0"},
		{"gzip;q=0", "gzip"},
		{"gzip;q=0;q=1"},
		{"gzip;q=1, gzip;q=NaN"},
		{"gzip;q=1, gzip;q=Inf"},
		{"gzip;q=0x1p-1"},
		{"gzip;q=1e-1"},
		{"gzip;q=+0.5"},
		{"gzip;q=.5"},
		{"gzip;q=-0"},
		{"gzip;q=0.0001"},
		{"gzip;q=1.5"},
		{"deflate, br"},
	}
	for _, h := range rejected {
		if acceptsGzip(h) {
			t.Errorf("expected %v to be rejected", h)
		}
	}
}
