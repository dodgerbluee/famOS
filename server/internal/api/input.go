package api

import (
	"errors"
	"fmt"
	"net/mail"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxTitle = 250
	maxText  = 10_000
	// A million in whole cents. Larger amounts are typing mistakes, and enough
	// of them would overflow a balance.
	maxAmount = 100_000_000
)

// cleanTitle trims a name or title and refuses an empty or endless one.
func cleanTitle(value *string, what string) error {
	*value = strings.TrimSpace(*value)
	switch {
	case *value == "":
		return fmt.Errorf("%s is required", what)
	case utf8.RuneCountInString(*value) > maxTitle:
		return fmt.Errorf("%s can be at most %d characters", what, maxTitle)
	}
	return nil
}

// checkIcon allows any emoji, also those made of several characters.
func checkIcon(value string) error {
	if utf8.RuneCountInString(value) > 16 {
		return errors.New("choose one emoji for the icon")
	}
	return nil
}

func checkAmount(cents int) error {
	if cents > maxAmount || cents < -maxAmount {
		return errors.New("that amount is too large")
	}
	return nil
}

// checkPastDate accepts no date, or a real one up to today.
func checkPastDate(value, what string, loc *time.Location) error {
	if value == "" {
		return nil
	}
	day, err := time.Parse(time.DateOnly, value)
	if err != nil {
		return fmt.Errorf("%s is not a valid date", what)
	}
	if err := checkYear(day); err != nil {
		return err
	}
	if value > time.Now().In(loc).Format(time.DateOnly) {
		return fmt.Errorf("%s cannot be in the future", what)
	}
	return nil
}

// checkYear refuses years that can only be typing mistakes.
func checkYear(at time.Time) error {
	if at.Year() < 1900 || at.Year() > 2200 {
		return errors.New("that year does not look right")
	}
	return nil
}

// dayInput reads a day someone filled in.
func dayInput(value string, loc *time.Location) (time.Time, error) {
	day, err := dateOnly(value, loc)
	if err != nil {
		return day, errors.New("that is not a valid date")
	}
	return day, checkYear(day)
}

// timeInput reads a moment, with or without an offset; without one it is the
// household's own time. A time the clocks skip in spring counts from after the skip.
func timeInput(value string, loc *time.Location) (time.Time, error) {
	at, err := time.Parse(time.RFC3339, value)
	if err != nil {
		if at, err = time.ParseInLocation("2006-01-02T15:04", value, loc); err != nil {
			return at, errors.New("that is not a valid date and time")
		}
		if at.Format("2006-01-02T15:04") != value {
			at = at.Add(time.Hour)
		}
	}
	return at, checkYear(at)
}

func checkText(value *string, what string) error {
	if value != nil && utf8.RuneCountInString(*value) > maxText {
		return fmt.Errorf("%s can be at most %d characters", what, maxText)
	}
	return nil
}

func firstError(problems ...error) error {
	for _, err := range problems {
		if err != nil {
			return err
		}
	}
	return nil
}

// checkPicture accepts an uploaded picture or a web address.
func checkPicture(addresses ...string) error {
	for _, address := range addresses {
		uploaded := strings.HasPrefix(address, "/") && !strings.HasPrefix(address, "//")
		web := strings.HasPrefix(address, "https://") || strings.HasPrefix(address, "http://")
		if len(address) > 2000 || address != "" && !uploaded && !web {
			return errors.New("that is not the address of a picture")
		}
	}
	return nil
}

// checkEventLength catches a mistyped year.
func checkEventLength(start, end time.Time) error {
	if end.After(start.AddDate(1, 0, 1)) {
		return errors.New("an event can last a year at most, so check the end date")
	}
	return nil
}

func checkEventText(title, description, location *string) error {
	if title != nil {
		if err := cleanTitle(title, "a title"); err != nil {
			return err
		}
	}
	return errors.Join(checkText(description, "the description"), checkText(location, "the location"))
}

var hexColor = regexp.MustCompile(`^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)

func checkColor(value *string) error {
	if value != nil && *value != "" && !hexColor.MatchString(*value) {
		return errors.New("that is not a color")
	}
	return nil
}

// cleanSource checks the fields of a calendar that are given.
func cleanSource(name, address, color *string) error {
	if name != nil {
		if err := cleanTitle(name, "a name"); err != nil {
			return err
		}
	}
	if address != nil && *address != "" {
		*address = strings.TrimSpace(*address)
		if rest, ok := strings.CutPrefix(*address, "webcal://"); ok {
			*address = "https://" + rest
		}
		parsed, err := url.Parse(*address)
		if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			return errors.New("the address must start with https:// or http://")
		}
	}
	return checkColor(color)
}

func checkReward(name, description, category, image *string, cost *int) error {
	if name != nil {
		if err := cleanTitle(name, "a name"); err != nil {
			return err
		}
	}
	if cost != nil {
		if *cost <= 0 {
			return errors.New("the cost must be above zero")
		}
		if err := checkAmount(*cost); err != nil {
			return err
		}
	}
	if category != nil && utf8.RuneCountInString(*category) > maxTitle {
		return fmt.Errorf("the category can be at most %d characters", maxTitle)
	}
	if image != nil {
		if err := checkPicture(*image); err != nil {
			return err
		}
	}
	return checkText(description, "the description")
}

// checkEmail trims an address and accepts none at all.
func checkEmail(value *string) error {
	*value = strings.TrimSpace(*value)
	if *value == "" {
		return nil
	}
	parsed, err := mail.ParseAddress(*value)
	if err != nil || parsed.Address != *value || len(*value) > maxTitle {
		return errors.New("that is not a valid email address")
	}
	return nil
}
