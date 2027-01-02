package api

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"unicode"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type CountdownAvatar struct {
	Name     string `json:"name"`
	PhotoURL string `json:"photoUrl"`
}

type countdownPerson struct {
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	Nicknames       []string `json:"nicknames"`
	MemberID        string   `json:"memberId"`
	PhotoURL        string   `json:"photoUrl"`
	MemberAvatarURL string   `json:"memberAvatarUrl"`
	memberName      string
}

var countdownPhotoPath = regexp.MustCompile(`^/api/uploads/[0-9a-f-]{36}\.(jpg|jpeg|png|gif|webp)$`)
var countdownOrdinalAlias = regexp.MustCompile(`^[0-9]+(?:st|nd|rd|th)$`)
var countdownPossessiveOrdinal = regexp.MustCompile(`\b([0-9]+(?:st|nd|rd|th))['’]s\b`)

func (h *FamilyBoardHandler) countdownPeople(familyID string) ([]countdownPerson, error) {
	rows, err := h.db.Query(`SELECT p.id, p.name, p.nicknames, COALESCE(m.id, ''), p.photo_url,
		COALESCE(m.avatar_url, ''), COALESCE(m.name, '')
		FROM countdown_people p
		LEFT JOIN family_members m ON m.id = p.member_id AND m.family_id = p.family_id AND m.role != 'kiosk'
		WHERE p.family_id = ? ORDER BY p.name COLLATE NOCASE, p.id`, familyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	people := []countdownPerson{}
	for rows.Next() {
		var person countdownPerson
		var nicknames string
		if err := rows.Scan(&person.ID, &person.Name, &nicknames, &person.MemberID, &person.PhotoURL, &person.MemberAvatarURL, &person.memberName); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(nicknames), &person.Nicknames); err != nil {
			return nil, err
		}
		people = append(people, person)
	}
	return people, rows.Err()
}

func (h *FamilyBoardHandler) ListCountdownPeople(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	people, err := h.countdownPeople(user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load friends and family")
		return
	}
	writeJSON(w, http.StatusOK, people)
}

func (h *FamilyBoardHandler) SaveCountdownPerson(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var person countdownPerson
	if err := readJSON(r, &person); err != nil {
		writeError(w, http.StatusBadRequest, "invalid person")
		return
	}
	person.Name = strings.TrimSpace(person.Name)
	if len(nameWords(person.Name)) == 0 || len(person.Name) > 160 || len(person.Nicknames) > 30 {
		writeError(w, http.StatusBadRequest, "enter a name and up to 30 nicknames")
		return
	}
	if person.PhotoURL != "" && !countdownPhotoPath.MatchString(person.PhotoURL) {
		writeError(w, http.StatusBadRequest, "upload a photo before saving")
		return
	}
	nicknames := []string{}
	seen := map[string]bool{strings.Join(nameWords(person.Name), " "): true}
	for _, nickname := range person.Nicknames {
		nickname = strings.TrimSpace(nickname)
		if len(nickname) > 160 {
			writeError(w, http.StatusBadRequest, "nickname is too long")
			return
		}
		key := strings.Join(nameWords(nickname), " ")
		if key != "" && !seen[key] {
			seen[key] = true
			nicknames = append(nicknames, nickname)
		}
	}
	rawNicknames, _ := json.Marshal(nicknames)
	id := chi.URLParam(r, "id")
	var memberID any
	if person.MemberID != "" {
		var exists bool
		if err := h.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM family_members WHERE id = ? AND family_id = ? AND role != 'kiosk')`, person.MemberID, user.FamilyID).Scan(&exists); err != nil {
			writeError(w, http.StatusInternalServerError, "could not verify household member")
			return
		}
		if !exists {
			writeError(w, http.StatusBadRequest, "choose a member of your household")
			return
		}
		memberID = person.MemberID
	}

	if id == "" {
		id = uuid.NewString()
		_, err := h.db.Exec(`INSERT INTO countdown_people (id, family_id, member_id, name, nicknames, photo_url) VALUES (?, ?, ?, ?, ?, ?)`,
			id, user.FamilyID, memberID, person.Name, string(rawNicknames), person.PhotoURL)
		if err != nil {
			writeCountdownPersonSaveError(w, err)
			return
		}
		h.hub.Broadcast("countdowns_updated", map[string]string{"familyId": user.FamilyID})
		writeJSON(w, http.StatusCreated, map[string]string{"id": id})
		return
	}
	result, err := h.db.Exec(`UPDATE countdown_people SET member_id = ?, name = ?, nicknames = ?, photo_url = ? WHERE id = ? AND family_id = ?`,
		memberID, person.Name, string(rawNicknames), person.PhotoURL, id, user.FamilyID)
	if err != nil {
		writeCountdownPersonSaveError(w, err)
		return
	}
	h.finishCountdownPersonChange(w, result, user.FamilyID)
}

func writeCountdownPersonSaveError(w http.ResponseWriter, err error) {
	if strings.Contains(err.Error(), "UNIQUE constraint failed: countdown_people.family_id, countdown_people.member_id") {
		writeError(w, http.StatusConflict, "that household member is already linked")
		return
	}
	writeError(w, http.StatusInternalServerError, "could not save person")
}

func (h *FamilyBoardHandler) DeleteCountdownPerson(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	result, err := h.db.Exec(`DELETE FROM countdown_people WHERE id = ? AND family_id = ?`, chi.URLParam(r, "id"), user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not remove person")
		return
	}
	h.finishCountdownPersonChange(w, result, user.FamilyID)
}

func (h *FamilyBoardHandler) finishCountdownPersonChange(w http.ResponseWriter, result sql.Result, familyID string) {
	count, err := result.RowsAffected()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not update person")
		return
	}
	if count == 0 {
		writeError(w, http.StatusNotFound, "person not found")
		return
	}
	h.hub.Broadcast("countdowns_updated", map[string]string{"familyId": familyID})
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func nameWords(value string) []string {
	return strings.FieldsFunc(strings.ToLower(value), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
	})
}

func (h *FamilyBoardHandler) attachCountdownAvatars(familyID string, countdowns []Countdown) {
	if len(countdowns) == 0 {
		return
	}
	people, err := h.countdownPeople(familyID)
	if err != nil {
		return
	}
	rows, err := h.db.Query(`SELECT id, name, COALESCE(avatar_url, '') FROM family_members WHERE family_id = ? AND role != 'kiosk'`, familyID)
	if err != nil {
		return
	}
	defer rows.Close()

	linked := make(map[string]bool, len(people))
	for _, person := range people {
		if person.MemberID != "" {
			linked[person.MemberID] = true
		}
	}
	for rows.Next() {
		var person countdownPerson
		if err := rows.Scan(&person.MemberID, &person.Name, &person.PhotoURL); err != nil {
			return
		}
		if !linked[person.MemberID] {
			people = append(people, person)
		}
	}
	if rows.Err() != nil {
		return
	}

	owners := make(map[string]int)
	byMember := make(map[string]int)
	maxWords := 0
	for index, person := range people {
		if person.MemberID != "" {
			byMember[person.MemberID] = index
		}
		for _, name := range append([]string{person.Name, person.memberName}, person.Nicknames...) {
			words := nameWords(name)
			if len(words) == 0 {
				continue
			}
			maxWords = max(maxWords, len(words))
			key := strings.Join(words, " ")
			if owner, exists := owners[key]; !exists {
				owners[key] = index
			} else if owner != index {
				owners[key] = -1 // An ambiguous nickname must never pick an arbitrary photo.
			}
		}
	}

	for i := range countdowns {
		item := &countdowns[i]
		if item.Category == "holiday" {
			item.Avatars = nil
			continue
		}
		seen := make(map[int]bool)
		add := func(index int) {
			if index < 0 || seen[index] {
				return
			}
			seen[index] = true
			item.people = append(item.people, index)
			person := people[index]
			photo := person.PhotoURL
			if photo == "" {
				photo = person.MemberAvatarURL
			}
			if photo != "" {
				item.Avatars = append(item.Avatars, CountdownAvatar{Name: person.Name, PhotoURL: photo})
			}
		}
		if memberID, ok := strings.CutPrefix(item.ID, "birthday:"); ok && item.Automatic {
			if index, exists := byMember[memberID]; exists {
				add(index)
			}
			continue
		}
		words := nameWords(item.Title)
		possessiveOrdinals := make(map[string]bool)
		for _, match := range countdownPossessiveOrdinal.FindAllStringSubmatch(strings.ToLower(item.Title), -1) {
			possessiveOrdinals[match[1]] = true
		}
		// Prefer a full name to an overlapping first name or nickname.
		for start := 0; start < len(words) && len(item.people) < 2; start++ {
			for end := min(start+maxWords, len(words)); end > start; end-- {
				key := strings.Join(words[start:end], " ")
				// An age such as "3rd Birthday" is not an alias. An explicit "3rd's Birthday" is.
				if countdownOrdinalAlias.MatchString(key) && !possessiveOrdinals[key] {
					continue
				}
				if index, exists := owners[key]; exists {
					add(index)
					start = end - 1
					break
				}
			}
		}
	}
}
