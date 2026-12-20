// Runs in Workbench before its own code. Playwright tells every Chromium to leave the keyring alone, and here it is wanted.
import { app } from "electron"

app.commandLine.appendSwitch("password-store", "gnome-libsecret")
