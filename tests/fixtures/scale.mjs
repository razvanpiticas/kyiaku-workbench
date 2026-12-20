// Shows Workbench at the scale that DISPLAY_SCALE names, as on a screen with that setting.
import { app } from "electron"

const scale = process.env.DISPLAY_SCALE
if (scale) app.commandLine.appendSwitch("force-device-scale-factor", scale)
