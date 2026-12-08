import { resolveChannel } from "./utils"
import path from "node:path"

const arg = process.argv[2]

const channel = arg === "dev" || arg === "beta" || arg === "prod" ? arg : resolveChannel()

const appId = channel === "prod" ? "app.concorde.desktop" : `app.concorde.desktop.${channel}`

const productName = channel === "prod" ? "Concorde" : `Concorde ${channel.charAt(0).toUpperCase() + channel.slice(1)}`

const summary = `Open source AI coding agent${channel !== "prod" ? ` (${channel})` : ""}`

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>${appId}</id>

  <metadata_license>CC0-1.0</metadata_license>
  <project_license>MIT</project_license>

  <name>${productName}</name>
  <summary>${summary}</summary>

  <description>
    <p>
      Concorde is an open source agent that helps you write and run code with any AI model.
    </p>
  </description>

  <launchable type="desktop-id">${appId}.desktop</launchable>

  <content_rating type="oars-1.1" />

</component>
`

const destination = path.join(process.argv[3] ?? "resources", `${appId}.metainfo.xml`)
await Bun.write(destination, xml)

console.log(`Generated metainfo for ${channel} at ${destination}`)
