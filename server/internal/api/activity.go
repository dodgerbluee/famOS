package api

import (
	"net/http"
	"strconv"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/service"
)

type ActivityHandler struct{ svc *service.ActivityService }

func (h *ActivityHandler) List(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days == 0 {
		days = 84
	}
	result, err := h.svc.List(r.Context(), user.FamilyID, days)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load activity")
		return
	}
	kind := r.URL.Query().Get("kind")
	if kind != "" && kind != "chore" && kind != "task" {
		writeError(w, http.StatusBadRequest, "invalid activity type")
		return
	}
	filtered := result[:0]
	for _, day := range result {
		if (kind == "" || day.Kind == kind) && ((day.Kind == "chore" && auth.HasPermission(user, "chores.view")) || (day.Kind == "task" && auth.HasPermission(user, "tasks.view"))) {
			filtered = append(filtered, day)
		}
	}
	writeJSON(w, http.StatusOK, filtered)
}
