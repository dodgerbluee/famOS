package api

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
)

// smartPlan is the Smart home file with its photos taken out. They are most of
// it, so a screen gets their addresses and fetches each photo once.
type smartPlan struct {
	length  int64
	profile json.RawMessage
	photos  map[string]smartPhoto
	outside string
}

type smartPhoto struct {
	kind string
	data []byte
}

// plan reads the file again only when it changed.
func (h *smartAPI) plan(q *smartRequest) (*smartPlan, error) {
	var length int64
	err := h.db.QueryRowContext(q.r.Context(), "SELECT length(profile) FROM smart_home WHERE family_id=?", q.family).Scan(&length)
	if errors.Is(err, sql.ErrNoRows) {
		return &smartPlan{profile: json.RawMessage("null")}, nil
	}
	if err != nil {
		return nil, err
	}
	if kept, ok := h.plans.Load(q.family); ok && kept.(*smartPlan).length == length {
		return kept.(*smartPlan), nil
	}
	var profile string
	if err := h.db.QueryRowContext(q.r.Context(), "SELECT profile FROM smart_home WHERE family_id=?", q.family).Scan(&profile); err != nil {
		return nil, err
	}
	plan := readSmartPlan(profile)
	plan.length = length
	h.plans.Store(q.family, plan)
	return plan, nil
}

func readSmartPlan(profile string) *smartPlan {
	plan := &smartPlan{profile: json.RawMessage(profile), photos: map[string]smartPhoto{}}
	var file map[string]json.RawMessage
	var photos []map[string]json.RawMessage
	if json.Unmarshal(plan.profile, &file) != nil || json.Unmarshal(file["photos"], &photos) != nil {
		return plan
	}
	for _, photo := range photos {
		image := plan.takeOut(photo, "image")
		if room, ok := photo["room"]; (!ok || string(room) == "null") && plan.outside == "" {
			// Everything behind a room belongs to that room, so this is the house itself.
			plan.outside = image
		}
		plan.takeOut(photo, "dayImage")
		var devices []map[string]json.RawMessage
		if json.Unmarshal(photo["devices"], &devices) == nil && devices != nil {
			for _, device := range devices {
				plan.takeOut(device, "overlay")
			}
			photo["devices"], _ = json.Marshal(devices)
		}
	}
	file["photos"], _ = json.Marshal(photos)
	if short, err := json.Marshal(file); err == nil {
		plan.profile = short
	}
	return plan
}

// takeOut replaces a picture inside the file with its address, which changes with the picture.
func (p *smartPlan) takeOut(from map[string]json.RawMessage, field string) string {
	var text string
	if json.Unmarshal(from[field], &text) != nil {
		return ""
	}
	head, body, _ := strings.Cut(text, ";base64,")
	data, err := base64.StdEncoding.DecodeString(body)
	kind := http.DetectContentType(data)
	if err != nil || !strings.HasPrefix(head, "data:image/") || kind != "image/jpeg" && kind != "image/png" && kind != "image/webp" {
		return ""
	}
	version := fmt.Sprintf("%x", sha256.Sum256(data))
	p.photos[version] = smartPhoto{kind, data}
	address := "/api/smart/photo/" + version
	from[field], _ = json.Marshal(address)
	return address
}

// housePhoto says where Home finds the photo of the outside of the house.
func (h *smartAPI) housePhoto(q *smartRequest) {
	plan, err := h.plan(q)
	if err != nil {
		q.broken()
		return
	}
	writeJSON(q.w, 200, map[string]string{"url": plan.outside})
}

func (h *smartAPI) photo(q *smartRequest) {
	plan, err := h.plan(q)
	if err != nil {
		q.broken()
		return
	}
	photo, ok := plan.photos[chi.URLParam(q.r, "version")]
	if !ok {
		q.fail(404, "There is no such photo")
		return
	}
	q.w.Header().Set("Content-Type", photo.kind)
	q.w.Header().Set("X-Content-Type-Options", "nosniff")
	q.w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	_, _ = q.w.Write(photo.data)
}
