# Changelog

## 0.17.0

- New pieces for holidays: **Drifting shapes** (hearts, balloons, shamrocks, petals, autumn leaves, bats) and **Row of shapes** (pumpkins, Easter eggs, hearts, shamrocks, leaves).
- **Birthday greeting** names whoever has a birthday that day.
- More colors for lights, sparkles, confetti and fireworks: red, white and blue, pink, pastel, orange and purple. Lights also in autumn colors.
- **Fireworks** can start at any time of the day.

## 0.16.1

- A **Text** piece can fill in the year by itself: write `{new year}` for the New Year that is nearest (in December that is already the next one), or `{year}` for this year.

## 0.16.0

- New pieces for a party: **Sparkling edges**, **Falling confetti** and **Fireworks**, which can go off by themselves at midnight on a date.

## 0.15.0

- Camera pop-ups show live video instead of a picture each second, for cameras that Home Assistant can stream with WebRTC.

## 0.14.4

- Remote on a phone: test a camera pop-up on one screen.

## 0.14.3

- Photos fade in smoothly on a Raspberry Pi, and the snow keeps falling while they do.

## 0.14.2

- The screen fades to black before it turns off, comes on gently, and changes brightness smoothly.

## 0.14.1

- Snow no longer stops for a moment every second on a Raspberry Pi whose display also has a calendar.
- A slideshow keeps its last photo while the Wi-Fi is down or the display is being edited, and asks again after 5 seconds instead of waiting for the next one.
- When the screen turns on, the slideshow's photo fades in slowly behind the rest.

## 0.14.0

- Raspberry Pi screens report when their power supply is too weak: Power problem turns on during a dip and for a minute after, and Power problem since restart stays on until the Pi restarts.
- Snow and lights move smoothly on a Raspberry Pi and take about half the work.
- Doors: a door can show its lock, as a small padlock after Open or Closed. Choose it under the door in the builder.
- New padlock icon.
- A wind condition that the National Weather Service cuts short shows the wind icon instead of a question mark.

## 0.13.1

- Doors: pictures of a door, garage door or window, shut or open, in place of the circled X and exclamation mark. The kind of sensor in Home Assistant decides which one.

## 0.13.0

- String of lights: twinkling bulbs around the edge of a display, along the top, or down the sides. Choose the colors, size and twinkle.
- Falling snow, in front of the photos and behind the words. Choose how many flakes, their size, speed and brightness.
- Countdown: the days until a date each year, and your own text on the day.
- Lights and snow cover the whole display, so clicks in the builder go through them. Click the background to find buttons for changing them.

## 0.12.1

- The Camera piece can fade when its picture changes, for a slideshow that Home Assistant shows as a camera.

## 0.12.0

- Raspberry Pi screens update themselves when you update this add-on, and go back to the version they had if the new one doesn't work.

## 0.11.0

- Camera pop-ups: show a camera over the display when someone rings the doorbell or a person is seen. Set them up under Pop-ups in the builder.
- Remote on a phone: open Wall Display in the Home Assistant app to choose what each screen shows from small pictures, turn it on or off, and set its brightness and transition. New screens appear by themselves.

## 0.10.0

- Each screen has Transition and Transition time controls in Home Assistant and under Screens. They override what the displays set, so a script can choose how a change looks.
- The forecast works with the US National Weather Service, which gives a chance of rain.
- Weather now can show the temperature from your own outdoor sensor.

## 0.9.0

- Screens fade or slide from one display to the next. Each display sets how it comes in and how many seconds that takes.
- New font: Oswald, a narrow one that suits large clocks.

## 0.8.0

- New font: Atkinson Hyperlegible, made to be easy to read.
- Calendars have a size setting for the dates and weekday letters.
- All-day events that start that day come first, above long ones such as a school break.
- Calendar text no longer runs up against the next day.
- Long door names shrink to fit instead of being cut off.
- Text and icons can have a shadow, for use over photos.
- A sensor's icon can go after its text. Forecasts show a drop beside the chance of rain.

## 0.7.0

- Snap an edge: put a piece's top, middle, bottom or a side exactly on a line of the display.
- Array: make evenly spread copies of a piece, or spread the selected pieces evenly.
- Select several pieces with Ctrl-click, to move, copy or delete them together.
- Drag the "Stops here" line to set how far a calendar may grow.

## 0.6.0

- Calendars can stop growing at the middle of the screen, or at a line you set.

## 0.5.1

- New icon.

## 0.5.0

- Each linked screen is now a device in Home Assistant (needs MQTT): choose its display, turn it on or off, set the brightness, and see its connection, last touch and health.
- On, off and brightness are also in the builder, under Screens.
- Touching a screen that is off turns it on.

## 0.4.0

- Calendars can hide each event once it is over.

## 0.3.0

- First version for Home Assistant.
- Builder with snapping, a grid and align buttons.
- Calendars grow and shrink with their events.
- Buttons, cameras, graphs, conditions and friendlier wording.
