# Smart

Sign in as an admin and open **Smart → Connect**. After connecting, use **Settings → Connection** to change the server or import a floor plan.

Kiosks can view and control devices by default. In **Settings → Access**, admins can limit kiosks to viewing or restrict the whole tab to admins. Parent and kid sessions have no Smart access.

1. Enter the Home Assistant base URL as seen from the famOS server. Use HTTPS when available. In a container, localhost refers to that container.
2. In Home Assistant, open your profile's Security tab and create a long-lived access token. Paste it into Smart and select **Test and connect**. The connection must support the [REST API](https://developers.home-assistant.io/docs/api/rest/) including template rendering.
3. Browse your Home Assistant areas directly or import a private Smart home JSON file in **Smart settings**. The file contains room names, floor geometry, marker positions and optional embedded images. Avoid committing personal profiles to Git.
4. Review **Settings → Rooms**. Names match without regard to case, punctuation or spaces. Ambiguous names stay unassigned. Choose overrides and photo device assignments, then select **Save changes**.
5. Open **Devices** to search for items, including those without a Home Assistant area. Assign a room or choose Auto to follow area matching. Use Hide to remove an item from the dashboard. Select its name to rename it or limit control to admins. These preferences apply only in famOS. Importing an updated plan preserves existing assignments.

Smart refreshes visible device states every ten seconds and after each command. It uses [area membership](https://www.home-assistant.io/template-functions/area_entities/) for lights, fans, switches, temperature and humidity. Hidden entities are excluded. **Room off** turns off every active light, fan and switch you can control in that room, including switched outlets.

The server stores the connection token in the family-scoped SQLite record in plaintext. Protect the database and backups. The token is never returned by the settings API. Disconnect clears the stored token and mappings while keeping the private floor plan. Revoke the token in Home Assistant to invalidate it there.

### Tesla in the garage

Smart looks for a Tesla vehicle tracker and Tesla Wall Connector sensors. The first-floor Model Y appears only when the selected tracker reports Home and Smart has synced. The garage photograph stays unchanged. Under **Settings → Rooms → Garage · Tesla Wall Connector & location**, select specific entities if the automatic choices are ambiguous. Tracker readings are limited to home or away. No coordinates are needed.

The garage card uses charger status to distinguish active charging from a plugged-in vehicle. A disconnected cable takes precedence. Session and lifetime energy appear in kWh when the source reports Wh, kWh or MWh. A dash means that reading is unavailable. These readings are independent of room switches.

### Seasonal lighting

Open **Settings → Rooms → Christmas lights** to show or hide the seasonal switches. Profiles with custom photo paths offer the controls automatically. Each switch starts off in visual mode. Visual changes last until you leave Smart. Assign a visible light or switch to use its live state and normal device permissions instead. Exterior can use any mapped room’s lighting. Each room can use its own. Hiding a seasonal control leaves the physical device unchanged.

The optional photo field `christmasPaths` takes an array of SVG path strings on a 700 × 394 coordinate grid. It traces bulbs along architectural details. Photos without paths use a simple strand, and floor views outline the selected rooms.

The garage photo shows live Wall Connector readings at the charger. Tap the lightning bolt to collapse or reopen the card.
