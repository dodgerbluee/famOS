package api

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// isHEIF reports whether buf starts with an HEIC/HEIF ftyp box.
// Android camera/gallery often labels these as image/jpeg or image.jpg;
// Go's DetectContentType does not recognize them, so they would otherwise
// be stored as .jpg and show as broken images in every browser that
// trusts Content-Type (including the kiosk).
func isHEIF(buf []byte) bool {
	if len(buf) < 12 || string(buf[4:8]) != "ftyp" {
		return false
	}
	boxSize := int(binary.BigEndian.Uint32(buf[0:4]))
	if boxSize < 16 {
		return false
	}
	if boxSize > len(buf) {
		boxSize = len(buf)
	}
	payload := buf[8:boxSize]
	if len(payload) >= 4 && string(payload[:4]) == "avif" {
		return false
	}
	heifBrands := map[string]bool{
		"heic": true, "heix": true, "hevc": true, "hevx": true,
		"heim": true, "heis": true, "hevm": true, "hevs": true,
		"mif1": true, "msf1": true, "heif": true,
	}
	for i := 0; i+4 <= len(payload); i += 4 {
		if heifBrands[string(payload[i:i+4])] {
			return true
		}
	}
	return false
}

const (
	maxPhotosTotal     = 5 << 30   // everyone's photos together
	maxPhotosPerPerson = 200 << 20 // one person's, in a day
)

type upload struct {
	at   time.Time
	size int64
}

type UploadsHandler struct {
	dir string

	mu     sync.Mutex
	recent map[string][]upload // by person
}

// uploadTime is how long one photo may take to arrive.
const uploadTime = 3 * time.Minute

func NewUploadsHandler(dataDir string) *UploadsHandler {
	dir := service.UploadsDir(dataDir)
	os.MkdirAll(dir, 0755)
	return &UploadsHandler{dir: dir, recent: map[string][]upload{}}
}

func (h *UploadsHandler) Upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 10<<20) // 10MB

	// A phone on a weak connection needs longer than other requests get.
	limits := http.NewResponseController(w)
	_ = limits.SetReadDeadline(time.Now().Add(uploadTime))
	_ = limits.SetWriteDeadline(time.Now().Add(uploadTime + 30*time.Second))

	file, header, err := r.FormFile("photo")
	if errors.Is(err, os.ErrDeadlineExceeded) {
		writeError(w, http.StatusRequestTimeout, "the photo took too long to arrive. Try again on a better connection")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "missing photo field")
		return
	}
	defer file.Close()

	// Read first 512 bytes to detect content type
	buf := make([]byte, 512)
	n, _ := io.ReadFull(file, buf)
	head := buf[:n]
	if isHEIF(head) {
		writeError(w, http.StatusBadRequest, "HEIC photos aren't supported — the app converts them to JPEG before upload")
		return
	}
	detected := http.DetectContentType(head)

	// Seek back to start
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to process file")
		return
	}

	// The bytes decide the type. A file name can claim anything.
	ext := ""
	switch {
	case strings.HasPrefix(detected, "image/jpeg"):
		ext = ".jpg"
	case strings.HasPrefix(detected, "image/png"):
		ext = ".png"
	case strings.HasPrefix(detected, "image/webp"):
		ext = ".webp"
	case strings.HasPrefix(detected, "image/gif"):
		ext = ".gif"
	default:
		writeError(w, http.StatusBadRequest, "unsupported image format")
		return
	}

	width, height, err := pictureSize(file)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if width > maxPictureSide || height > maxPictureSide {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("this photo is too large: at most %d by %d pixels", maxPictureSide, maxPictureSide))
		return
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to process file")
		return
	}

	person := ""
	if user := auth.UserFromContext(r.Context()); user != nil {
		person = user.MemberID
	}
	if !h.allow(person, header.Size, time.Now()) {
		writeError(w, http.StatusTooManyRequests, "you added a lot of photos today, try again tomorrow")
		return
	}
	if h.stored()+header.Size > maxPhotosTotal {
		writeError(w, http.StatusInsufficientStorage, "there is no room for more photos")
		return
	}

	filename := uuid.New().String() + ext
	if err := h.store(file, filename); err != nil {
		logs.Warnf("save photo: %v", err)
		writeError(w, http.StatusInternalServerError, "could not save this photo")
		return
	}

	url := fmt.Sprintf("/api/uploads/%s", filename)
	writeJSON(w, http.StatusCreated, map[string]string{"url": url})
}

// allow counts a photo toward what one person may add in a day.
func (h *UploadsHandler) allow(person string, size int64, now time.Time) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	kept, total := []upload{}, size
	for _, earlier := range h.recent[person] {
		if now.Sub(earlier.at) < 24*time.Hour {
			kept = append(kept, earlier)
			total += earlier.size
		}
	}
	allowed := total <= maxPhotosPerPerson
	if allowed {
		kept = append(kept, upload{now, size})
	}
	h.recent[person] = kept
	return allowed
}

func (h *UploadsHandler) stored() int64 {
	var total int64
	_ = filepath.WalkDir(h.dir, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if info, err := entry.Info(); err == nil && info.Mode().IsRegular() {
			total += info.Size()
		}
		return nil
	})
	return total
}

// store gives the photo its name only once it is whole.
func (h *UploadsHandler) store(photo io.Reader, name string) error {
	partial, err := os.CreateTemp(h.dir, ".upload-*")
	if err != nil {
		return err
	}
	defer os.Remove(partial.Name())
	_, err = io.Copy(partial, photo)
	if err := errors.Join(err, partial.Close()); err != nil {
		return err
	}
	return os.Rename(partial.Name(), filepath.Join(h.dir, name))
}

func (h *UploadsHandler) Serve(w http.ResponseWriter, r *http.Request) {
	filename := chi.URLParam(r, "filename")
	if strings.HasPrefix(filename, ".") || strings.Contains(filename, "/") {
		http.NotFound(w, r)
		return
	}

	// A stored photo never changes: a new one gets a new name.
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	path := filepath.Join(h.dir, filename)
	if info, err := os.Stat(path); err != nil || info.IsDir() {
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
		return
	}
	http.ServeFile(w, r, path)
}
