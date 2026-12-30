package api

import (
	"encoding/json"
	"math"
	"strings"
)

// musicLibraryItem is one playlist, album or artist as the browser sees it:
// enough to label it and start it, nothing that identifies the upstream account.
type musicLibraryItem struct {
	URI             string `json:"uri"`
	Name            string `json:"name"`
	Favorite        bool   `json:"favorite"`
	Artwork         string `json:"artwork"`
	Hidden          bool   `json:"hidden,omitempty"`
	CustomCover     bool   `json:"customCover,omitempty"`
	OriginalArtwork string `json:"originalArtwork,omitempty"`
	// Year and Artists answer only for albums, where Music Assistant has them,
	// and are what gives an album card its second line. They are left out of
	// the response for playlists and artists rather than sent as blanks.
	Year    int      `json:"year,omitempty"`
	Artists []string `json:"artists,omitempty"`
}

// musicPlayerRef is one speaker a session may select.
type musicPlayerRef struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Default   bool   `json:"default"`
	Available bool   `json:"available"`
}

type musicLibraryResponse struct {
	Playlists       []musicLibraryItem `json:"playlists"`
	Albums          []musicLibraryItem `json:"albums"`
	Artists         []musicLibraryItem `json:"artists"`
	Players         []musicPlayerRef   `json:"players"`
	AlbumServerID   string             `json:"albumServerId,omitempty"`
	AlbumsTruncated bool               `json:"albumsTruncated,omitempty"`
	// Totals is how many items each listing holds in all, which is what lets a
	// screen head a section "24 items" and footer it "Showing 1-24 of 96"
	// instead of only what the current page happens to hold.
	Totals musicLibraryTotals `json:"totals"`
}

// musicLibraryTotals is the size of each library listing. A nil count means
// Music Assistant did not answer that count, which a screen reads as "no total
// to quote" rather than as a library that really is empty.
type musicLibraryTotals struct {
	Playlists *int `json:"playlists,omitempty"`
	Albums    *int `json:"albums,omitempty"`
	Artists   *int `json:"artists,omitempty"`
}

// musicNowPlaying is what a family screen shows for one player.
type musicNowPlaying struct {
	PlayerID    string `json:"playerId"`
	PlayerName  string `json:"playerName"`
	Track       string `json:"track"`
	Artist      string `json:"artist"`
	Artwork     string `json:"artwork"`
	State       string `json:"state"`
	Volume      *int   `json:"volume"`
	Available   bool   `json:"available"`
	QueueItemID string `json:"queueItemId,omitempty"`
	// Elapsed and Duration are whole seconds of the track the queue is on,
	// which is what a progress bar needs. Both stay zero while nothing is
	// loaded, so a screen can tell "just started" from "nothing playing".
	Elapsed  int `json:"elapsed"`
	Duration int `json:"duration"`
}

// musicCommandResponse confirms what was sent upstream. It never carries an
// upstream body or the bearer token.
type musicCommandResponse struct {
	Status   string `json:"status"`
	PlayerID string `json:"playerId"`
	Action   string `json:"action,omitempty"`
	URI      string `json:"uri,omitempty"`
	Volume   *int   `json:"volume,omitempty"`
}

// maLibraryItem mirrors the fields read from a Music Assistant library item.
// Everything else the upstream sends - provider ids, versions, local paths,
// playback statistics - is dropped rather than forwarded.
type maLibraryItem struct {
	URI      string  `json:"uri"`
	Name     string  `json:"name"`
	Favorite bool    `json:"favorite"`
	Image    maImage `json:"image"`
	// A slim summary listing carries no top-level picture at all: the
	// thumbnail it means for a list view lives under metadata.images.
	Metadata struct {
		Images []maImage `json:"images"`
	} `json:"metadata"`
	// An album listing answers with the year it was released and the artists
	// credited on it. Neither field appears on a playlist or artist listing, so
	// both stay at their zero value there.
	Year    int           `json:"year"`
	Artists []maArtistRef `json:"artists"`
}

// maArtistRef is one artist credited on a library item. Only the name is read:
// the ids and URIs are of no use to a card that already has a name to print.
type maArtistRef struct {
	Name string `json:"name"`
}

// maImage is one Music Assistant picture reference. Music Assistant has
// serialized an item's image three ways: a bare path or URL string on older
// builds, an object carrying the path plus how to reach it on current ones,
// and nothing at all on slim summary listings. All three land here, and none
// of them may fail a listing over a picture.
type maImage struct {
	Type               string
	Path               string
	Provider           string
	RemotelyAccessible bool
	ProxyID            string
}

func (m *maImage) UnmarshalJSON(data []byte) error {
	// The old spelling is a bare string; json also answers null here without
	// touching the target, so "no picture" arrives through this door too.
	var bare string
	if json.Unmarshal(data, &bare) == nil {
		m.Path = bare
		return nil
	}
	var shaped struct {
		Type               string `json:"type"`
		Path               string `json:"path"`
		Provider           string `json:"provider"`
		RemotelyAccessible bool   `json:"remotely_accessible"`
		ProxyID            string `json:"proxy_id"`
	}
	if err := json.Unmarshal(data, &shaped); err != nil {
		// A shape this code does not know is still an item worth listing:
		// report it pictureless rather than fail the whole library over it.
		return nil
	}
	*m = maImage{
		Type:               shaped.Type,
		Path:               shaped.Path,
		Provider:           shaped.Provider,
		RemotelyAccessible: shaped.RemotelyAccessible,
		ProxyID:            shaped.ProxyID,
	}
	return nil
}

// pickThumb returns the picture a list view should show from the images a
// slim summary listing carries: the thumbnail when one is named, otherwise
// the first image with something behind it.
func pickThumb(images []maImage) maImage {
	var first maImage
	for _, image := range images {
		if strings.TrimSpace(image.Path) == "" && image.ProxyID == "" {
			continue
		}
		if image.Type == "" || image.Type == "thumb" {
			return image
		}
		if first.Path == "" && first.ProxyID == "" {
			first = image
		}
	}
	return first
}

// maPlayer mirrors the player object Music Assistant answers players/get and
// players/all with. Availability and volume are pointers because older Music
// Assistant builds omit them, and "unknown" must not read as "off". Volume
// arrives as a JSON number, so a float reads both the whole percents current
// builds send and the 0.0-1.0 fractions older ones did.
type maPlayer struct {
	PlayerID    string   `json:"player_id"`
	Name        string   `json:"name"`
	Available   *bool    `json:"available"`
	VolumeLevel *float64 `json:"volume_level"`
}

func (p maPlayer) available() bool {
	return p.Available == nil || *p.Available
}

// volume reports the speaker's level as a FamOS percent, or nil when Music
// Assistant did not say one. A missing volume_level must not read as "0%"
// (which a family screen would render as muted), so the distinction travels
// as a pointer.
//
// Music Assistant reports volume_level as a whole percent between 0 and 100,
// which is the scale every FamOS surface - the slider, the readout and the
// control body - already uses. Older builds answered with a float between 0.0
// and 1.0 instead, so the scale is settled here, once, on the way in, and no
// other part of the handler has to know what upstream sent.
func (p maPlayer) volume() *int {
	if p.VolumeLevel == nil {
		return nil
	}
	level := maVolumePercent(*p.VolumeLevel)
	switch {
	case level < 0:
		level = 0
	case level > 100:
		level = 100
	}
	return &level
}

// maVolumePercent scales one Music Assistant volume_level to a FamOS percent.
// Current builds report whole percents, and a whole number is already one: a
// speaker at 1 % must read as 1 %, not as a fraction to be multiplied back up.
// Only a value with a fraction in it can be the old 0.0-1.0 scale, which no
// current build sends, so 0.42 still reads as 42 %.
func maVolumePercent(level float64) int {
	if level < 1.0 && level != math.Trunc(level) {
		return int(level*100 + 0.5)
	}
	return int(level + 0.5)
}

// maQueue mirrors player_queues/get_active_queue: the queue's state plus the
// item it is on.
type maQueue struct {
	QueueID     string       `json:"queue_id"`
	State       string       `json:"state"`
	ElapsedTime float64      `json:"elapsed_time"`
	CurrentItem *maQueueItem `json:"current_item"`
}

// maQueueItem is the track a queue is on. Music Assistant answers the queue
// item with its own display name, length and picture, and carries the full
// track one level down under media_item - where the artist is a list of
// credited names rather than the single string the queue item shows.
type maQueueItem struct {
	QueueItemID string  `json:"queue_item_id"`
	Name        string  `json:"name"`
	Duration    float64 `json:"duration"`
	Image       maImage `json:"image"`
	Media       struct {
		Name    string `json:"name"`
		Artists []struct {
			Name string `json:"name"`
		} `json:"artists"`
		Metadata struct {
			Images []maImage `json:"images"`
		} `json:"metadata"`
	} `json:"media_item"`
}

// title prefers the track's own name and falls back to the queue item's
// display name, which Music Assistant formats as "Artist - Title" when it has
// no full track to show. A screen would rather print that than nothing.
func (i *maQueueItem) title() string {
	if name := strings.TrimSpace(i.Media.Name); name != "" {
		return name
	}
	return strings.TrimSpace(i.Name)
}

// artist joins the credited artists the way a now-playing line reads them.
// A single-name credit needs no separator at all.
func (i *maQueueItem) artist() string {
	names := make([]string, 0, len(i.Media.Artists))
	for _, artist := range i.Media.Artists {
		if name := strings.TrimSpace(artist.Name); name != "" {
			names = append(names, name)
		}
	}
	return strings.Join(names, ", ")
}
