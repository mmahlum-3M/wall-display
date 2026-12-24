# What a screen may report about itself: name, and how Home Assistant should treat it
FACTS = {
    "cpu_temperature": ("CPU temperature", {"device_class": "temperature", "unit_of_measurement": "°C", "state_class": "measurement"}),
    "memory_used": ("Memory used", {"unit_of_measurement": "%", "state_class": "measurement", "icon": "mdi:memory"}),
    "disk_free": ("Disk free", {"unit_of_measurement": "%", "state_class": "measurement", "icon": "mdi:sd"}),
    "wifi_signal": ("Wi-Fi signal", {"device_class": "signal_strength", "unit_of_measurement": "dBm", "state_class": "measurement"}),
    "ip_address": ("IP address", {"icon": "mdi:ip-network"}),
    "resolution": ("Resolution", {"icon": "mdi:monitor-screenshot"}),
    "started": ("Started", {"device_class": "timestamp"}),
}
# The same, for things that are either fine or a problem
PROBLEMS = {
    "power_low": ("Power problem", {"device_class": "problem", "icon": "mdi:flash-alert"}),
    "power_dipped": ("Power problem since restart", {"device_class": "problem", "icon": "mdi:flash-alert-outline"}),
}

# How a screen changes to its next display. The first leaves it to that display.
TRANSITIONS = {"": "Set by the display", "fade": "Fade", "black": "Fade through black", "left": "Slide in from the right",
               "up": "Slide in from below", "none": "Change at once"}
