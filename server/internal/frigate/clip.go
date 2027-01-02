package frigate

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	maxClip     = 300 << 20
	clipTimeout = 50 * time.Second
	clipKept    = 5 * time.Minute
	clipsKept   = 4
)

// Clip is the recording of one event. It is a file, as a phone plays a video
// only from a server that can send any part of it, which Frigate does not.
type Clip struct {
	file *os.File
	Size int64
	at   time.Time
}

// Reader reads the clip from its start. Every viewer gets their own.
func (c *Clip) Reader() *io.SectionReader { return io.NewSectionReader(c.file, 0, c.Size) }

type clipCache struct {
	sync.Mutex
	clips map[string]*Clip
}

// GetEventSnapshot is the full picture of an event, for when it has no recording.
func (c *Client) GetEventSnapshot(ctx context.Context, id string) ([]byte, string, error) {
	if !eventID.MatchString(id) {
		return nil, "", ErrUnknownEvent
	}
	c = c.pinned()
	base, _, _ := c.config()
	return c.picture(ctx, base+"/api/events/"+id+"/snapshot.jpg")
}

// GetEventClip fetches the recording of an event and keeps it for a few minutes.
func (c *Client) GetEventClip(ctx context.Context, id string) (*Clip, error) {
	if !eventID.MatchString(id) {
		return nil, ErrUnknownEvent
	}
	c = c.pinned()
	// One at a time: a player asks for several parts of the same clip at once.
	c.clips.Lock()
	defer c.clips.Unlock()
	for key, clip := range c.clips.clips {
		if time.Since(clip.at) > clipKept {
			delete(c.clips.clips, key)
		}
	}
	if clip := c.clips.clips[id]; clip != nil {
		return clip, nil
	}
	clip, err := c.fetchClip(ctx, id)
	if err != nil {
		return nil, err
	}
	if c.clips.clips == nil {
		c.clips.clips = map[string]*Clip{}
	}
	if len(c.clips.clips) >= clipsKept {
		oldest := ""
		for key, kept := range c.clips.clips {
			if oldest == "" || kept.at.Before(c.clips.clips[oldest].at) {
				oldest = key
			}
		}
		delete(c.clips.clips, oldest)
	}
	c.clips.clips[id] = clip
	return clip, nil
}

func (c *Client) fetchClip(ctx context.Context, id string) (*Clip, error) {
	ctx, cancel := context.WithTimeout(ctx, clipTimeout)
	defer cancel()
	client := *c.httpClient
	client.Timeout = clipTimeout
	c.httpClient = &client
	base, _, _ := c.config()
	resp, err := c.doRequest(ctx, http.MethodGet, base+"/api/events/"+id+"/clip.mp4")
	if err != nil {
		return nil, fmt.Errorf("camera server not reachable: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "video/") {
		return nil, fmt.Errorf("the camera server sent no recording (%d)", resp.StatusCode)
	}
	file, err := os.CreateTemp("", "horizon-clip-*")
	if err != nil {
		return nil, err
	}
	// Without a name the system frees the space once nobody reads it any more.
	if err := os.Remove(file.Name()); err != nil {
		file.Close()
		return nil, err
	}
	size, err := io.Copy(file, io.LimitReader(resp.Body, maxClip+1))
	if err == nil && (size == 0 || size > maxClip) {
		err = errors.New("the recording is empty or too long")
	}
	if err != nil {
		file.Close()
		return nil, err
	}
	return &Clip{file: file, Size: size, at: time.Now()}, nil
}
