package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// safeArtwork turns an upstream image reference into a URL the browser may
// load. Music Assistant returns either an absolute provider URL or a path on
// its own origin; both are rebuilt from parsed pieces so credentials,
// fragments and odd schemes (javascript:, data:) cannot ride along. Anything
// that is not a plain http(s) address is dropped. The origin is the family's
// configured Music Assistant address, used to expand a root-relative artwork
// path onto the right host.
func safeArtwork(origin, raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" || len(value) > musicMaxArtworkLen || strings.ContainsAny(value, " \t\r\n") {
		return ""
	}
	// A root-relative path is Music Assistant's own artwork route. A
	// protocol-relative one would inherit whatever scheme the page happens to
	// use, so it is refused rather than guessed at.
	if strings.HasPrefix(value, "/") && !strings.HasPrefix(value, "//") && origin != "" {
		value = origin + value
	}

	parsed, err := url.Parse(value)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.Host == "" || parsed.User != nil || strings.Contains(parsed.Host, "@") {
		return ""
	}

	// Only the address itself survives: scheme, host, path and a query with
	// any credentials stripped. The fragment is dropped because it never
	// reaches the image server anyway.
	return (&url.URL{Scheme: parsed.Scheme, Host: parsed.Host, Path: parsed.Path, RawQuery: stripArtworkQuery(parsed.RawQuery)}).String()
}

// Browsers on the public HTTPS site cannot load covers from a private HTTP
// Music Assistant. Keep public provider images direct, but relay the configured
// server's image routes through FamOS. The signature binds the exact resource
// to this household's current connection; the endpoint is not a general proxy.
func (s *musicSession) browserArtwork(raw string) string {
	origin := s.client.Origin()
	if !strings.HasPrefix(raw, origin+"/") {
		return raw
	}
	path := strings.TrimPrefix(raw, origin)
	if !musicArtworkPath(path) {
		return ""
	}
	return "/api/music/artwork?" + (url.Values{
		"image": {path}, "sig": {base64.RawURLEncoding.EncodeToString(s.artworkSignature(path))},
	}).Encode()
}

func musicArtworkPath(path string) bool {
	u, err := url.ParseRequestURI(path)
	if err != nil || len(path) > 8192 || u.IsAbs() || u.Host != "" || strings.ContainsAny(u.Path, "\\%") {
		return false
	}
	for _, part := range strings.Split(u.Path, "/") {
		if part == ".." || part == "." {
			return false
		}
	}
	return u.Path == "/imageproxy" || strings.HasPrefix(u.Path, "/imageproxy/") || strings.HasPrefix(u.Path, "/image/")
}

func (s *musicSession) artworkSignature(path string) []byte {
	mac := hmac.New(sha256.New, []byte(s.server.Token))
	io.WriteString(mac, "famos-music-artwork-v1\x00"+s.server.ID+"\x00"+s.client.Origin()+"\x00"+path)
	return mac.Sum(nil)
}

var musicArtworkClient = &http.Client{
	Timeout:       5 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (h *MusicHandler) GetArtwork(w http.ResponseWriter, r *http.Request) {
	session, ok := h.begin(w, r)
	if !ok {
		return
	}
	path := r.URL.Query().Get("image")
	sig, err := base64.RawURLEncoding.DecodeString(r.URL.Query().Get("sig"))
	if err != nil || !musicArtworkPath(path) || !hmac.Equal(sig, session.artworkSignature(path)) {
		http.NotFound(w, r)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, session.client.Origin()+path, nil)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	// Music Assistant's image routes need neither the connection token nor the
	// browser's cookies. Never forward upstream headers, redirects or errors.
	resp, err := musicArtworkClient.Do(req)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer resp.Body.Close()
	const maxCoverBytes = 2 << 20
	if resp.StatusCode != http.StatusOK || resp.ContentLength > maxCoverBytes {
		http.NotFound(w, r)
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxCoverBytes+1))
	if err != nil || len(body) > maxCoverBytes {
		http.NotFound(w, r)
		return
	}
	contentType := http.DetectContentType(body)
	switch contentType {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
	default:
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=1800")
	w.Write(body)
}

// artworkSafeParams are the only query parameter names that may travel to
// the browser on an artwork URL: names that pick a rendering (size, format,
// version), never a credential. The list is deliberately an allowlist rather
// than a blocklist of credential names. Providers sign artwork URLs with
// whatever parameter names they like - S3 presigned URLs use x-amz-*, Google
// signed URLs use x-goog-*, Azure shared access signatures use short names
// like se, st and sig - and a blocklist can only name the shapes it has
// already met. AC14 promises no credentials reach a family screen, so an
// unseen parameter is dropped rather than trusted: the worst case is artwork
// that loads at its default rendering, never a secret in the open.
var artworkSafeParams = map[string]bool{
	"size": true, "format": true, "fm": true, "version": true, "v": true, "ver": true,
	"width": true, "w": true, "height": true, "h": true, "quality": true, "q": true,
	"dpr": true, "fit": true, "crop": true, "auto": true, "webp": true,
	"thumbnail": true, "thumb": true, "resolution": true, "res": true,
}

// stripArtworkQuery keeps only the parameters known to pick a rendering. A
// query that parses cleanly keeps its safe parameters, whatever the rest of
// it carried; one that does not parse at all is dropped outright.
func stripArtworkQuery(raw string) string {
	if raw == "" {
		return ""
	}
	values, err := url.ParseQuery(raw)
	if err != nil {
		return ""
	}
	safe := url.Values{}
	for name, held := range values {
		if artworkSafeParams[strings.ToLower(name)] {
			safe[name] = held
		}
	}
	if len(safe) == 0 {
		return ""
	}
	return safe.Encode()
}

// itemArtwork is the picture a family screen can load for one library item:
// the item's own image first, then the thumbnail a slim summary listing
// keeps under its metadata instead.
func itemArtwork(origin string, item maLibraryItem) string {
	if artwork := artworkURL(origin, item.Image); artwork != "" {
		return artwork
	}
	return artworkURL(origin, pickThumb(item.Metadata.Images))
}

// queueArtwork is the now-playing picture: the queue item's own image first,
// then the thumbnail the full track under media_item carries, whichever one
// Music Assistant filled in.
func queueArtwork(origin string, item maQueueItem) string {
	if artwork := artworkURL(origin, item.Image); artwork != "" {
		return artwork
	}
	return artworkURL(origin, pickThumb(item.Media.Metadata.Images))
}

// artworkURL turns one Music Assistant image reference into a URL the
// browser may load without a token. Music Assistant has handed out pictures
// three ways across its versions, and each needs its own answer.
func artworkURL(origin string, image maImage) string {
	path := strings.TrimSpace(image.Path)
	// Prefer an opaque proxy ID for covers that would otherwise require
	// a plain HTTP fetch or whose path is not directly browser-loadable.
	if origin != "" && image.ProxyID != "" && (!image.RemotelyAccessible || !strings.HasPrefix(path, "https://")) {
		return origin + "/imageproxy/" + url.PathEscape(image.ProxyID) +
			"?size=" + strconv.Itoa(musicArtworkProxySize)
	}
	if path == "" {
		return ""
	}
	// A remotely accessible image answers on its own; safeArtwork still
	// strips credentials and refuses odd schemes off it.
	if image.RemotelyAccessible {
		return safeArtwork(origin, path)
	}
	if origin == "" {
		return ""
	}
	// Older builds carry no id. A path on Music Assistant's own address is
	// its preview route, which it serves directly.
	if strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//") {
		return safeArtwork(origin, path)
	}
	// A provider URL the build never marked reachable - signed, expiring,
	// or simply unreachable from a family screen - only Music Assistant can
	// fetch, so it travels through the legacy proxy form, where the path is
	// encoded twice. A bare URL with no provider named beside it is the old
	// string spelling, which the upstream only ever used for loadable
	// addresses.
	if strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://") {
		if image.Provider == "" {
			return safeArtwork(origin, path)
		}
		return origin + "/imageproxy?path=" + url.QueryEscape(url.QueryEscape(path)) +
			"&provider=" + url.QueryEscape(image.Provider) +
			"&size=" + strconv.Itoa(musicArtworkProxySize)
	}
	return ""
}

// musicUnsafeURISchemes name schemes that execute or embed rather than
// identify a resource. They must never reach the browser as an item uri.
var musicUnsafeURISchemes = map[string]bool{
	"javascript": true, "vbscript": true, "data": true, "file": true, "blob": true, "about": true,
}

// browserSafeURI keeps an upstream URI to something a browser can be handed
// without surprise: a short scheme-prefixed address with no credentials,
// fragment or whitespace. Library URIs, https addresses and opaque provider
// ids (spotify:track:123, which Music Assistant emits for provider items)
// all qualify; a bare path, a javascript: pseudo-URL or a runaway string
// does not. Playback still accepts only library:// uris, so a provider item
// can be listed and labelled but never sent to play_media.
func browserSafeURI(raw string) bool {
	if len(raw) > musicMaxURILen || strings.ContainsAny(raw, " \t\r\n\"'<>\\") {
		return false
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.User != nil || parsed.Fragment != "" {
		return false
	}
	if musicUnsafeURISchemes[strings.ToLower(parsed.Scheme)] {
		return false
	}
	// Either a scheme-prefixed address with a host (library://playlist/1) or
	// an opaque provider id without one (spotify:track:123). A bare path or
	// a scheme-relative //host/path has no scheme and was refused above.
	return parsed.Host != "" || parsed.Opaque != ""
}

// clip bounds an upstream string without cutting a multi-byte character in
// half, so one runaway name cannot bloat every library response.
func clip(value string, max int) string {
	if utf8.RuneCountInString(value) <= max {
		return value
	}
	return string([]rune(value)[:max]) + "…"
}
