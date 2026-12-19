# Smart

Sign in as an admin and open **Smart → Connect**. Parent, kid and kiosk sessions cannot use this page or its API.

1. Enter the Home Assistant base URL as seen from the famOS server. Use HTTPS when available. In a container, localhost refers to that container.
2. In Home Assistant, open your profile's Security tab and create a long-lived access token. Paste it into Smart and select **Test and connect**. The connection must support the [REST API](https://developers.home-assistant.io/docs/api/rest/) including template rendering.
3. Browse your Home Assistant areas directly or import a private Smart home JSON file in **Smart settings**. The file contains room names, floor geometry, marker positions and optional embedded images. Avoid committing personal profiles to Git.
4. Review **Room matching**. Names match without regard to case, punctuation or spaces. Ambiguous names stay unassigned. Choose overrides and photo device assignments, then select **Save mappings**.

Smart refreshes visible device states every ten seconds and after each command. It uses [area membership](https://www.home-assistant.io/template-functions/area_entities/) for lights, fans, switches, temperature and humidity. Hidden entities are excluded. **Room off** turns off every active light, fan and switch listed in that area, including switched outlets.

The server stores the connection token in the family-scoped SQLite record in plaintext. Protect the database and backups. The token is never returned by the settings API. Disconnect clears the stored token and mappings while keeping the private floor plan. Revoke the token in Home Assistant to invalidate it there.
