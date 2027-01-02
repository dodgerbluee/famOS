# Smart

Sign in as an admin and open **Integrations → Home Assistant**, where you can also change the server later. A floor plan is imported under **House settings → Connection and plan**, which opens from the gear on the house page.

Kiosks can view and control devices by default. In **House settings → Wall screens**, admins can limit kiosks to viewing or restrict all of it to admins. Parents and kids have no Smart access at first. An admin can give one person **See the Smart home page** and **Switch lights and devices** under **Settings → Family → Edit**; they get what a kiosk gets, never the connection or private icons.

1. Enter the Home Assistant base URL as seen from the famOS server. Use HTTPS when available. In a container, localhost refers to that container.
2. In Home Assistant, open your profile's Security tab and create a long-lived access token. Paste it there, select **Test connection** and then **Save**. The connection must support the [REST API](https://developers.home-assistant.io/docs/api/rest/) including template rendering.
3. Browse your Home Assistant areas directly or import a private Smart home JSON file in **House settings → Connection and plan**. The file contains room names, floor geometry, marker positions and optional embedded images. Avoid committing personal profiles to Git.
4. Open **House settings** and go through the rooms. Names match without regard to case, punctuation or spaces. Ambiguous names stay unassigned. Under **About this room**, choose another area or temperature sensor if the automatic one is wrong. Every change saves at once.
5. Each device has a switch for whether it shows. Press its name to rename it, move it to another room or limit it to admins. The search finds a device in any room. Devices that belong to no room are under **Without a room**, and those switched off under **Hidden**. These preferences apply only in famOS. Importing an updated plan preserves existing assignments.

Smart refreshes visible device states every ten seconds and after each command. It uses [area membership](https://www.home-assistant.io/template-functions/area_entities/) for lights, fans, switches, temperature and humidity. Hidden entities are excluded. **Room off** turns off every active light, fan and switch you can control in that room, including switched outlets.

The server stores the connection token encrypted in the database. The key is a file in the same data folder, so protect that folder and its backups. The token is never returned by the settings API. Disconnect clears the stored token and mappings while keeping the private floor plan. Revoke the token in Home Assistant to invalidate it there.

### Tesla in the garage

Smart looks for a Tesla vehicle tracker and Tesla Wall Connector sensors. The first-floor Model Y appears only when the selected tracker reports Home and Smart has synced. The garage photograph stays unchanged. Under **House settings → Tesla**, select specific entities if the automatic choices are ambiguous. Tracker readings are limited to home or away. No coordinates are needed.

The garage card uses charger status to distinguish active charging from a plugged-in vehicle. A disconnected cable takes precedence. Session and lifetime energy appear in kWh when the source reports Wh, kWh or MWh. A dash means that reading is unavailable. These readings are independent of room switches.

### Explore the house

Smart has no place of its own in the menu: tap the house on Home, anywhere its picture shows. Someone who may not see Home finds **House** in the menu instead.

It opens on the front of the house when there is a photo of it, filling the screen. The strip along the bottom goes to each room that has a photo, back outside, and to the floor plan, where both floors show together. A dot means the lights are on there. On the floor plan, select a room to see its devices, and select it again or use **View room** to open its photo. **Controls** shows or hides the devices of the room in view. On an upright screen, swipe the photo to look around. The arrow at the top left goes back one step, and from the front to Home.

### Seasonal lighting

Open **House settings → Christmas** to show or hide the seasonal switches. Profiles with custom photo paths offer the controls automatically. Each switch starts off in visual mode. Visual changes last until you leave Smart. Assign a visible light or switch to use its live state and normal device permissions instead. Exterior can use any mapped room’s lighting. Each room can use its own. Hiding a seasonal control leaves the physical device unchanged.

The optional photo field `christmasPaths` takes an array of SVG path strings on a 700 × 394 coordinate grid. It traces bulbs along architectural details. Photos without paths use a simple strand, and floor views outline the selected rooms.

The garage photo shows live Wall Connector readings at the charger. Tap the lightning bolt to collapse or reopen the card.

### Camera and Nanit icons

As an admin, open a room photo, the exterior, or either floor and select **Place icons**. Tap the location, choose an icon type, select the Home Assistant entities, and save. Repeat for each location. To edit an icon, return to **Place icons**, tap the icon, and choose **Move** or **Remove**. Moving requires a new tap and **Save icon**. Icons belong to the current photo or floor. The two floor projections share positions. Keep room names stable when replacing a photo and check the placement after changing the crop.

- **Camera** and **Nanit camera** open an in-page viewer. Pick a visible Home Assistant camera entity, including cameras provided by Frigate or Nanit. The picker only offers cameras assigned to the room you tapped. For the exterior, choose one of the rooms marked on the front. Use **House settings** to move a camera to another room. A camera available only through the separate famOS Cameras tab needs a Home Assistant camera entity first. The viewer requests the Home Assistant [camera proxy](https://github.com/home-assistant/core/blob/dev/homeassistant/components/camera/__init__.py) through famOS. It tries MJPEG video, then still frames every two seconds. Audio and two-way talk are unavailable.
- **Nanit Sound + Light** can link a light or switch plus a separate sound switch or media player. Either source is optional. A player uses play and stop. The volume slider follows the media player or a single 0–100 volume number on the same Home Assistant device. If there are multiple sources or no automatic match, edit the icon and choose **Volume**. The slider sends the selected percentage on release. Existing device visibility and admin-only rules apply. The [Nanit integration](https://github.com/wealthystudent/ha-nanit) must expose controllable entities for these actions.

Icons are private by default. Enable sharing individually to allow kiosks to see them. A view-only kiosk can view shared video but cannot change devices. Hiding an icon does not change the permissions of an underlying light or switch elsewhere in Smart. Mark a device admin-only in House settings to restrict it everywhere in Smart. Saved icons are family settings and survive profile imports. No camera URL or token belongs in a floor plan.

### Flights

The Flights page uses the same connection. Install the [FlightRadar24 integration](https://github.com/AlexandrErohin/home-assistant-flightradar24) in Home Assistant and choose how far around home it watches; the page finds its **Current in area** sensor by itself. Whoever may see Smart may see Flights. Screens receive places as a distance from home, never its coordinates. Horizon looks every 30 seconds, also while nobody has the page open, and lists the last five that have left. Aircraft photos load from the address that FlightRadar24 gives.
