import { Link, Meta } from "@solidjs/meta"
import touchIcon from "../assets/favicon/apple-touch-icon.png"
import icon from "../assets/favicon/web-app-manifest-192x192.png"

export { icon as brandIcon }

export const Favicon = () => {
  return (
    <>
      <Link rel="icon" type="image/png" href={icon} sizes="192x192" />
      <Link rel="apple-touch-icon" sizes="180x180" href={touchIcon} />
      <Link rel="manifest" href={`${import.meta.env.BASE_URL}site.webmanifest`} />
      <Meta name="apple-mobile-web-app-title" content="Concorde" />
    </>
  )
}
