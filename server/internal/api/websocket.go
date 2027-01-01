package api

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/dodgerbluee/famOS/server/internal/logs"
)

// Gorilla checks that browser WebSocket origins match the request host.
var upgrader = websocket.Upgrader{}

type WSMessage struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

// outgoing is one message and the permission a person needs to receive it.
type outgoing struct {
	data       []byte
	permission string
}

// Messages that carry private data. The rest only say that something changed.
var messagePermissions = map[string]string{
	"sanders_cash_accounts":    "sanders_cash.view",
	"sanders_cash_transaction": "sanders_cash.view",
	"chore_templates_updated":  "chores.view",
	"motion_alert":             "cameras.view",
	"calendar_synced":          "calendar.view",
	"calendar_sync_error":      "calendar.edit",
}

type Client struct {
	hub             *Hub
	conn            *websocket.Conn
	send            chan outgoing
	sessionIsActive func() bool
	may             func(permission string) bool
}

type Hub struct {
	clients    map[*Client]bool
	broadcast  chan outgoing
	register   chan *Client
	unregister chan *Client
	mu         sync.RWMutex
}

func NewHub() *Hub {
	return &Hub{
		clients:    make(map[*Client]bool),
		broadcast:  make(chan outgoing, 256),
		register:   make(chan *Client),
		unregister: make(chan *Client),
	}
}

func (h *Hub) Run() {
	for {
		select {
		case client := <-h.register:
			h.mu.Lock()
			h.clients[client] = true
			h.mu.Unlock()
		case client := <-h.unregister:
			h.mu.Lock()
			if _, ok := h.clients[client]; ok {
				delete(h.clients, client)
				close(client.send)
			}
			h.mu.Unlock()
		case message := <-h.broadcast:
			h.mu.Lock()
			for client := range h.clients {
				select {
				case client.send <- message:
				default:
					close(client.send)
					delete(h.clients, client)
				}
			}
			h.mu.Unlock()
		}
	}
}

func (h *Hub) Broadcast(msgType string, payload any) {
	data, err := json.Marshal(WSMessage{
		Type:    msgType,
		Payload: mustMarshal(payload),
	})
	if err != nil {
		logs.Warnf("broadcast marshal error: %v", err)
		return
	}
	h.broadcast <- outgoing{data: data, permission: messagePermissions[msgType]}
}

func mustMarshal(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func ServeWS(hub *Hub, w http.ResponseWriter, r *http.Request, sessionIsActive func(*http.Request) bool, may func(*http.Request, string) bool) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		logs.Warnf("websocket upgrade error: %v", err)
		return
	}

	client := &Client{hub: hub, conn: conn, send: make(chan outgoing, 256),
		sessionIsActive: func() bool { return sessionIsActive(r) },
		may:             func(permission string) bool { return may(r, permission) }}
	hub.register <- client

	go client.writePump()
	go client.readPump()
}

const (
	wsWriteWait  = 10 * time.Second
	wsPongWait   = 70 * time.Second
	wsPingPeriod = 30 * time.Second
)

func (c *Client) readPump() {
	defer func() {
		c.hub.unregister <- c
		c.conn.Close()
	}()
	c.conn.SetReadLimit(64 << 10)
	c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
	})
	for {
		_, _, err := c.conn.ReadMessage()
		if err != nil {
			break
		}
	}
}

// writePump pings so a tablet that dropped off the network is noticed here, and
// so the browser sees the closed socket and reconnects.
func (c *Client) writePump() {
	ticker := time.NewTicker(wsPingPeriod)
	defer func() {
		ticker.Stop()
		c.conn.Close()
	}()
	for {
		select {
		case msg, ok := <-c.send:
			if !ok || !c.sessionIsActive() {
				return
			}
			if msg.permission != "" && !c.may(msg.permission) {
				continue
			}
			c.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := c.conn.WriteMessage(websocket.TextMessage, msg.data); err != nil {
				return
			}
		case <-ticker.C:
			if !c.sessionIsActive() {
				return
			}
			if err := c.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(wsWriteWait)); err != nil {
				return
			}
			// Scripts cannot see a ping, and a page wants to know when a server hangs.
			c.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := c.conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"alive"}`)); err != nil {
				return
			}
		}
	}
}
