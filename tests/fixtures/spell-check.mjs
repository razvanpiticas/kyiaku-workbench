// Runs in Workbench before its own code. Windows brings its own spell checker for common languages, so the member uses one
// that Chromium always needs a dictionary for. Every request goes to the proxy that SPELL_CHECK_PROXY names.
import { app } from "electron"

app.commandLine.appendSwitch("lang", "af")
app.commandLine.appendSwitch("proxy-server", process.env["SPELL_CHECK_PROXY"])
