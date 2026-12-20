package api

import (
	"regexp"
	"strings"
	"unicode"
)

var volumeIDPattern = regexp.MustCompile(`^number\.[a-z0-9_]+$`)

// Keep volume tied to the physical device, even when its controls have different HA names.
func matchVolumeSources(areas []smartArea) {
	byDevice := map[string]string{}
	for _, a := range areas {
		for _, e := range a.Entities {
			if e.Device == "" || !volumeIDPattern.MatchString(e.ID) {
				continue
			}
			if id, ok := byDevice[e.Device]; ok && id != e.ID {
				byDevice[e.Device] = ""
			} else {
				byDevice[e.Device] = e.ID
			}
		}
	}
	for _, a := range areas {
		for i := range a.Entities {
			e := &a.Entities[i]
			if strings.HasPrefix(e.ID, "media_player.") && e.Volume != nil {
				e.VolumeSource = e.ID
			} else if strings.HasPrefix(e.ID, "switch.") || strings.HasPrefix(e.ID, "media_player.") {
				e.VolumeSource = byDevice[e.Device]
			}
			e.Device = ""
		}
	}
}

func (m smartMarker) volumeID(areas []smartArea) string {
	var source string
	for _, a := range areas {
		for _, e := range a.Entities {
			if e.ID == m.Sound && e.State != "unavailable" && e.State != "unknown" {
				source = e.VolumeSource
				if m.Volume != "" {
					source = m.Volume
				}
			}
		}
	}
	if source == "" {
		return ""
	}
	for _, a := range areas {
		for _, e := range a.Entities {
			if e.ID == source && e.State != "unavailable" && e.State != "unknown" && (volumeIDPattern.MatchString(source) || source == m.Sound && e.Volume != nil) {
				return source
			}
		}
	}
	return ""
}

func normalizeRoom(name string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, name)
}

func (m smartMarker) cameraInRoom(areas []smartArea, b map[string]string) bool {
	room := m.Room
	if strings.HasPrefix(m.Scene, "room:") {
		room = strings.TrimPrefix(m.Scene, "room:")
	}
	if room == "" || b["hide:"+m.Camera] == "1" {
		return false
	}
	id, explicit := b["area:"+room]
	if !explicit {
		for _, a := range areas {
			if a.ID != "" && normalizeRoom(a.Name) == normalizeRoom(room) {
				if id != "" {
					id = ""
					break
				}
				id = a.ID
			}
		}
	}
	for _, a := range areas {
		for _, e := range a.Entities {
			if e.ID != m.Camera {
				continue
			}
			if target := b["room:"+m.Camera]; target != "" {
				return target == room
			}
			if id != "" && id == a.ID {
				return true
			}
		}
	}
	return false
}
