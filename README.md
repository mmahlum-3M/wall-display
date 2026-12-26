# Wall Display

Build displays by drag and drop inside Home Assistant and show them on linked screens.

- `addon/wall_display`: Home Assistant add-on (newer versions call these apps). It holds the builder, stores your displays and feeds the screens.
- `addon/wall_display/player.py`: the player for each screen. A native Qt program, no browser.
- `pi`: sets up a Raspberry Pi to run the player and keep it up to date.
- `emulator`: runs all of it on a Windows computer, for building and testing displays.

## Emulator (Windows)

Double-click `emulator/Start Emulator.bat`. It needs Python from python.org and sets itself up on the first run. Enter the address of your Home Assistant and it shows a code, like the Pi: link it in Wall Display, under **Screens**.

- **Screen** picks the shape of the emulated screen. Click it to act out a touch.
- **Change a sample sensor** (sample data only) tries out conditions, door states and buttons.
- **Act out a lost connection** shows what the Pi does when Home Assistant is down.
- **Change connection** can instead run a separate builder on this computer, with sample data or with your devices. The last needs a long-lived access token from an administrator account, which is saved unencrypted in `.wall-display-emulator` in your user folder.

A builder on this computer keeps its own displays. To move a display, use **Export** in one builder and **Import** in the other.

## 1. Home Assistant

1. In the add-on store, open the menu, choose **Repositories** and add `https://github.com/mmahlum-3M/wall-display`.
2. Install **Wall Display** and start it. The first install builds the add-on and can take a few minutes.
3. Turn on **Show in sidebar** and open it.

No access token is needed. Photos come from folders in Home Assistant's media library. For a slideshow that Home Assistant shows as a camera, such as Album Slideshow, use the Camera piece and turn on its fade.

## 2. Raspberry Pi

Use a second SD card with Raspberry Pi OS (64-bit, with desktop). On the Pi, or over SSH:

    curl -L https://github.com/mmahlum-3M/wall-display/archive/main.tar.gz | tar xz
    bash wall-display-main/pi/install.sh <Home Assistant address>
    sudo reboot

The picture fits itself to the screen's resolution, and is turned a quarter when a vertical display meets a horizontal screen or the other way round. If it comes out upside down, or you want displays of both shapes on one screen, run the installer again with a fixed turn after the address: 0, 90, 180 or 270. The screen shows a six-digit code. In the builder, under **Screens**, check that the code matches and choose **Link**. Then pick a display for it.

The installer asks for the Pi's password, and sets the Pi to sign in by itself and never blank the screen. If something goes wrong, `journalctl -b -t wall-display` on the Pi shows what the player said.

### Updates

The SD card can stay where it is. When you update the Wall Display add-on, each linked Pi fetches the player that belongs to it and restarts with it. The screen is dark for a few seconds. If the new player can't start, draw and reach Home Assistant within four minutes, the Pi goes back to the one it had, and tries again a day later at the earliest. The version is shown on the screen's device in Home Assistant.

This doesn't update Raspberry Pi OS or the libraries the player uses. For those, over SSH: `sudo apt update && sudo apt full-upgrade`, and run the installer again. The player comes over your own network without encryption, so only use this on a network you trust.

## 3. Control screens from Home Assistant

With MQTT set up in Home Assistant, every linked screen is a device under the MQTT integration. For a screen named Kitchen:

| Entity | What it does |
|---|---|
| `select.kitchen_display` | Choose the display |
| `switch.kitchen_screen` | Turn the screen on or off. A touch also turns it on. |
| `number.kitchen_brightness` | Brightness, 5 to 100% |
| `select.kitchen_transition` | How the screen changes display: fade, slide and so on, or "Set by the display" |
| `number.kitchen_transition_time` | Seconds a change takes, up to 10. 0 leaves it to the display. |
| `binary_sensor.kitchen_connected` | Whether the screen is connected |
| `sensor.kitchen_last_touched` | When it was last touched |

It also reports its address, resolution, start time and free disk space, and on a Raspberry Pi its CPU temperature, memory and Wi-Fi signal, plus a button to restart the player. **Power problem** turns on when the Pi gets too little power, and **Power problem since restart** stays on until the Pi restarts. They work with the usual actions:

    - action: select.select_option
      target:
        entity_id: select.kitchen_display
      data:
        option: "Late night"
    - action: number.set_value
      target:
        entity_id: number.kitchen_brightness
      data:
        value: 30

Brightness uses the backlight when the Pi can control it, as on Raspberry Pi touch displays. On other monitors the picture is darkened instead. Off puts the monitor to sleep where the Pi supports it, and otherwise shows black.

### With an event

This works without MQTT, and can change every screen at once:

    - event: wall_display_show
      event_data:
        display: "Late night"
        unit: "Kitchen"

Leave out `unit` to change every screen. **Show from a script** in the builder gives this with your names filled in, and tells you what happened with the last request.

## Remote on a phone

Open Wall Display on a phone, in the Home Assistant app, and it shows a remote instead of the builder. Each linked screen has a switch, a picture of every display to choose from, brightness, transition, and **Test a pop-up**, which opens one on that screen only. Screens you link later appear by themselves. **Open the builder** at the bottom goes to the full builder. Home Assistant shows Wall Display in the sidebar to administrators only.

## Placing pieces

Pieces snap to the edges and center of the display and to each other. A green line marks the center of the display, a pink one anything else. **Snap** and **Grid** are at the top; hold Alt while dragging to place freely. **Align on display**, in each piece's settings, moves it exactly to an edge or the center. **Snap an edge** puts one of its edges on a line, such as its top on the middle of the display.

Ctrl-click to select several pieces, and Ctrl+A for all of them. **Array** spreads them evenly over the display or half of it. With one piece selected, it makes that many copies.

A calendar's height follows its events, growing down from its top or up from its bottom, and stops at the edge of the display with "+2 more". **Stop growing at** can stop it sooner, at the middle of the screen or at a line you set. You can also drag the **Stops here** line on the screen. Set **Height** to **Stays as I set it** to turn growing off. Turn on **Hide events once they are over** to clear the day as it goes; all-day events stay until midnight. Other pieces don't move out of its way, so leave room for a busy week.

## Changing from one display to another

Click an empty part of a display to set how it comes in: a fade, a fade through black, a slide, or at once. **Seconds it takes** can be 0.1 to 10. It applies however the change is made: a script, a button, or the list under Screens. A screen can override it with its own **Transition** settings, under Screens or from Home Assistant. Set them before you change the display.

## Camera pop-ups

Under **Pop-ups** in the builder, choose a camera and the sensor that opens it, such as a doorbell or a person sensor. A large one covers the screen and a small one sits in a corner. It stays while the sensor is on, plus the seconds you set, for at most five minutes. A large one goes over a small one.

The picture is live video when Home Assistant can stream the camera with WebRTC, and a new still each second when it cannot. A screen with weak Wi-Fi gets a coarser picture, so that it stays smooth.

A tap closes it. A small one then stays away until its sensor has been quiet for a minute; a large one comes back at the next ring. Pop-ups never show on a screen that is off. If the screen is turned on while one is still open, it shows then. **Test** shows it now, also in quiet hours. The picture is renewed every second.

## Chance of rain

The forecast shows it when the weather service gives one. Home Assistant's default (Met.no, "Forecast Home") usually doesn't. In the US, add the National Weather Service integration and choose its weather entity for the forecast.

## Buttons, cameras and conditions

- **Button** needs a touchscreen. A screen can only do what the buttons on its current display do. Use **Ask for a second tap** for locks and garage doors.
- **Camera** shows a new still picture every few seconds, not live video.
- **Text** can hold a year that keeps itself right: `Happy New Year {new year}` says the coming year from July on, and the current one from January. `{year}` is always the current year.
- **Fireworks** wait for midnight on their date, New Year's unless you change it. Choose **All the time** to see them now. **Sparkling edges** make way while they last.
- **String of lights**, **Sparkling edges**, **Falling snow**, **Falling confetti**, **Drifting shapes** and **Fireworks** cover the whole display, so clicks go through them. Click the background, then use the **Change** buttons on the right. **Row of shapes** fills its box with pumpkins, eggs, hearts, shamrocks or leaves, downward when the box is taller than wide. **Countdown** shows the days until a date each year. **Birthday greeting** takes a list like `Ann 3-14, Bob 7-2` and names whoever it is that day.
- **Conditions**, at the bottom of every piece's settings, change its color, hide it or show it depending on any entity. If the entity has no value, only "unavailable or unknown" is true.

## If the connection drops

The screen keeps its last display, clock, calendar and photos. After a minute, sensor values change to `--` and doors to Unknown, so an old "Closed" is never shown as current.

## Fonts

Atkinson Hyperlegible, by the Braille Institute of America, and Oswald, by the Oswald Project Authors, are included under the SIL Open Font License. To add more:

Put `.ttf` files in `addon/wall_display/static/fonts`, named like `Oswald-Light.ttf` (Light, Regular, Medium or Bold), and rebuild the add-on. They appear in the builder and are sent to the screens.

## Tests

    python addon/tests/test_ha.py
    node addon/tests/calendar.test.js
    python addon/tests/test_mqtt.py    (needs: pip install aiomqtt amqtt)
    python addon/tests/test_popups.py
    python addon/tests/test_update.py  (needs: bash, pip install -r pi/requirements.txt)
