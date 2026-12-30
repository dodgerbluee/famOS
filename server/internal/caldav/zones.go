package caldav

import (
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-ical"
)

// resolveZones gives every event of a calendar a timezone that Go knows.
// Outlook and Exchange write Windows names, other apps make up their own, and an
// event whose zone cannot be read would otherwise vanish.
func resolveZones(calendar *ical.Calendar, home *time.Location) {
	described := map[string]*ical.Component{}
	for _, child := range calendar.Children {
		if child.Name == ical.CompTimezone {
			id, _ := child.Props.Text(ical.PropTimezoneID)
			described[id] = child
		}
	}
	known := map[string]string{}
	for _, child := range calendar.Children {
		if child.Name != ical.CompEvent {
			continue
		}
		for _, props := range child.Props {
			for i := range props {
				id := props[i].Params.Get(ical.PropTimezoneID)
				if id == "" {
					continue
				}
				name, ok := known[id]
				if !ok {
					name = zoneName(id, described[id], home)
					known[id] = name
				}
				if name == "" {
					props[i].Params.Del(ical.PropTimezoneID)
				} else {
					props[i].Params.Set(ical.PropTimezoneID, name)
				}
			}
		}
	}
}

// zoneName finds the usual name for a timezone. Empty means the household's own.
func zoneName(id string, described *ical.Component, home *time.Location) string {
	if name := usualName(id); name != "" {
		return name
	}
	if described == nil {
		return ""
	}
	if location := described.Props.Get("X-LIC-LOCATION"); location != nil {
		if name := usualName(location.Value); name != "" {
			return name
		}
	}
	return matchingZone(described, home)
}

func usualName(id string) string {
	id = strings.Trim(strings.TrimSpace(id), `"`)
	if name, ok := windowsZones[strings.ToLower(id)]; ok {
		return name
	}
	// Some apps put their own address in front: /example.org/20050126_1/America/Chicago.
	parts := strings.Split(strings.Trim(id, "/"), "/")
	for i := range parts {
		name := strings.Join(parts[i:], "/")
		if name == "" || strings.EqualFold(name, "local") {
			continue
		}
		if _, err := time.LoadLocation(name); err == nil {
			return name
		}
	}
	return ""
}

// matchingZone looks for a zone with the same hours as the calendar describes,
// the household's own first.
func matchingZone(described *ical.Component, home *time.Location) string {
	winter, summer, found := 0, 0, false
	month := time.Month(0) // when summer time starts
	for _, part := range described.Children {
		prop := part.Props.Get(ical.PropTimezoneOffsetTo)
		if prop == nil {
			continue
		}
		offset, ok := offsetSeconds(prop.Value)
		if !ok {
			continue
		}
		if part.Name == ical.CompTimezoneDaylight {
			summer, month = offset, startMonth(part)
		} else {
			winter, found = offset, true
		}
	}
	if !found {
		return ""
	}
	fits := func(loc *time.Location) bool {
		changes := clockChanges(loc, time.Now().Year())
		if month == 0 {
			_, offset := time.Now().In(loc).Zone()
			return len(changes) == 0 && offset == winter
		}
		for _, change := range changes {
			if change.before == winter && change.after == summer && change.at.Month() == month {
				return true
			}
		}
		return false
	}
	if home != nil && fits(home) {
		return ""
	}
	for _, name := range commonZones {
		if loc, err := time.LoadLocation(name); err == nil && fits(loc) {
			return name
		}
	}
	return ""
}

func startMonth(part *ical.Component) time.Month {
	if rule := part.Props.Get(ical.PropRecurrenceRule); rule != nil {
		for _, field := range strings.Split(rule.Value, ";") {
			if value, ok := strings.CutPrefix(field, "BYMONTH="); ok {
				if month, err := strconv.Atoi(value); err == nil {
					return time.Month(month)
				}
			}
		}
	}
	if start := part.Props.Get(ical.PropDateTimeStart); start != nil && len(start.Value) >= 6 {
		if month, err := strconv.Atoi(start.Value[4:6]); err == nil {
			return time.Month(month)
		}
	}
	return 0
}

// offsetSeconds reads "-0600" and "+054500".
func offsetSeconds(value string) (int, bool) {
	value = strings.TrimSpace(value)
	if len(value) != 5 && len(value) != 7 {
		return 0, false
	}
	digits, err := strconv.Atoi((value[1:] + "00")[:6])
	if err != nil {
		return 0, false
	}
	seconds := digits/10000*3600 + digits/100%100*60 + digits%100
	switch value[0] {
	case '-':
		return -seconds, true
	case '+':
		return seconds, true
	}
	return 0, false
}

// commonZones are tried in this order when only the hours are known.
var commonZones = []string{
	"America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Phoenix", "America/Anchorage",
	"Pacific/Honolulu", "America/Halifax", "America/St_Johns", "America/Bogota", "America/Sao_Paulo", "Europe/London", "Europe/Berlin", "Europe/Athens",
	"Europe/Moscow", "Africa/Lagos", "Africa/Johannesburg", "Asia/Dubai", "Asia/Karachi", "Asia/Kolkata", "Asia/Kathmandu", "Asia/Dhaka", "Asia/Bangkok",
	"Asia/Shanghai", "Asia/Tokyo", "Australia/Brisbane", "Australia/Sydney", "Australia/Adelaide", "Pacific/Auckland", "UTC",
}

// windowsZones are the names that Windows, Outlook and Exchange use, in small
// letters, from the Unicode list "windowsZones".
var windowsZones = map[string]string{
	"dateline standard time": "Etc/GMT+12", "utc-11": "Etc/GMT+11", "aleutian standard time": "America/Adak",
	"hawaiian standard time": "Pacific/Honolulu", "marquesas standard time": "Pacific/Marquesas", "alaskan standard time": "America/Anchorage",
	"utc-09": "Etc/GMT+9", "pacific standard time (mexico)": "America/Tijuana", "utc-08": "Etc/GMT+8",
	"pacific standard time": "America/Los_Angeles", "us mountain standard time": "America/Phoenix", "mountain standard time (mexico)": "America/Mazatlan",
	"mountain standard time": "America/Denver", "yukon standard time": "America/Whitehorse", "central america standard time": "America/Guatemala",
	"central standard time": "America/Chicago", "easter island standard time": "Pacific/Easter", "central standard time (mexico)": "America/Mexico_City",
	"canada central standard time": "America/Regina", "sa pacific standard time": "America/Bogota", "eastern standard time (mexico)": "America/Cancun",
	"eastern standard time": "America/New_York", "haiti standard time": "America/Port-au-Prince", "cuba standard time": "America/Havana",
	"us eastern standard time": "America/Indiana/Indianapolis", "turks and caicos standard time": "America/Grand_Turk", "paraguay standard time": "America/Asuncion",
	"atlantic standard time": "America/Halifax", "venezuela standard time": "America/Caracas", "central brazilian standard time": "America/Cuiaba",
	"sa western standard time": "America/La_Paz", "pacific sa standard time": "America/Santiago", "newfoundland standard time": "America/St_Johns",
	"tocantins standard time": "America/Araguaina", "e. south america standard time": "America/Sao_Paulo", "sa eastern standard time": "America/Cayenne",
	"argentina standard time": "America/Argentina/Buenos_Aires", "greenland standard time": "America/Nuuk", "montevideo standard time": "America/Montevideo",
	"magallanes standard time": "America/Punta_Arenas", "saint pierre standard time": "America/Miquelon", "bahia standard time": "America/Bahia",
	"utc-02": "Etc/GMT+2", "mid-atlantic standard time": "Etc/GMT+2", "azores standard time": "Atlantic/Azores", "cape verde standard time": "Atlantic/Cape_Verde",
	"utc": "UTC", "coordinated universal time": "UTC", "gmt standard time": "Europe/London", "greenwich standard time": "Atlantic/Reykjavik",
	"sao tome standard time": "Africa/Sao_Tome", "morocco standard time": "Africa/Casablanca", "w. europe standard time": "Europe/Berlin",
	"central europe standard time": "Europe/Budapest", "romance standard time": "Europe/Paris", "central european standard time": "Europe/Warsaw",
	"w. central africa standard time": "Africa/Lagos", "jordan standard time": "Asia/Amman", "gtb standard time": "Europe/Bucharest",
	"middle east standard time": "Asia/Beirut", "egypt standard time": "Africa/Cairo", "e. europe standard time": "Europe/Chisinau",
	"syria standard time": "Asia/Damascus", "west bank standard time": "Asia/Hebron", "south africa standard time": "Africa/Johannesburg",
	"fle standard time": "Europe/Kyiv", "israel standard time": "Asia/Jerusalem", "south sudan standard time": "Africa/Juba",
	"kaliningrad standard time": "Europe/Kaliningrad", "sudan standard time": "Africa/Khartoum", "libya standard time": "Africa/Tripoli",
	"namibia standard time": "Africa/Windhoek", "arabic standard time": "Asia/Baghdad", "turkey standard time": "Europe/Istanbul",
	"arab standard time": "Asia/Riyadh", "belarus standard time": "Europe/Minsk", "russian standard time": "Europe/Moscow",
	"e. africa standard time": "Africa/Nairobi", "volgograd standard time": "Europe/Volgograd", "iran standard time": "Asia/Tehran",
	"arabian standard time": "Asia/Dubai", "astrakhan standard time": "Europe/Astrakhan", "azerbaijan standard time": "Asia/Baku",
	"russia time zone 3": "Europe/Samara", "mauritius standard time": "Indian/Mauritius", "saratov standard time": "Europe/Saratov",
	"georgian standard time": "Asia/Tbilisi", "caucasus standard time": "Asia/Yerevan", "afghanistan standard time": "Asia/Kabul",
	"west asia standard time": "Asia/Tashkent", "ekaterinburg standard time": "Asia/Yekaterinburg", "pakistan standard time": "Asia/Karachi",
	"qyzylorda standard time": "Asia/Qyzylorda", "india standard time": "Asia/Kolkata", "sri lanka standard time": "Asia/Colombo",
	"nepal standard time": "Asia/Kathmandu", "central asia standard time": "Asia/Bishkek", "bangladesh standard time": "Asia/Dhaka",
	"omsk standard time": "Asia/Omsk", "myanmar standard time": "Asia/Yangon", "se asia standard time": "Asia/Bangkok",
	"altai standard time": "Asia/Barnaul", "w. mongolia standard time": "Asia/Hovd", "north asia standard time": "Asia/Krasnoyarsk",
	"n. central asia standard time": "Asia/Novosibirsk", "tomsk standard time": "Asia/Tomsk", "china standard time": "Asia/Shanghai",
	"north asia east standard time": "Asia/Irkutsk", "singapore standard time": "Asia/Singapore", "w. australia standard time": "Australia/Perth",
	"taipei standard time": "Asia/Taipei", "ulaanbaatar standard time": "Asia/Ulaanbaatar", "aus central w. standard time": "Australia/Eucla",
	"transbaikal standard time": "Asia/Chita", "tokyo standard time": "Asia/Tokyo", "north korea standard time": "Asia/Pyongyang",
	"korea standard time": "Asia/Seoul", "yakutsk standard time": "Asia/Yakutsk", "cen. australia standard time": "Australia/Adelaide",
	"aus central standard time": "Australia/Darwin", "e. australia standard time": "Australia/Brisbane", "aus eastern standard time": "Australia/Sydney",
	"west pacific standard time": "Pacific/Port_Moresby", "tasmania standard time": "Australia/Hobart", "vladivostok standard time": "Asia/Vladivostok",
	"lord howe standard time": "Australia/Lord_Howe", "bougainville standard time": "Pacific/Bougainville", "russia time zone 10": "Asia/Srednekolymsk",
	"magadan standard time": "Asia/Magadan", "norfolk standard time": "Pacific/Norfolk", "sakhalin standard time": "Asia/Sakhalin",
	"central pacific standard time": "Pacific/Guadalcanal", "russia time zone 11": "Asia/Kamchatka", "new zealand standard time": "Pacific/Auckland",
	"utc+12": "Etc/GMT-12", "fiji standard time": "Pacific/Fiji", "chatham islands standard time": "Pacific/Chatham",
	"utc+13": "Etc/GMT-13", "tonga standard time": "Pacific/Tongatapu", "samoa standard time": "Pacific/Apia", "line islands standard time": "Pacific/Kiritimati",
}
