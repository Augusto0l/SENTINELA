import Link from "next/link"
import type { ComponentPropsWithoutRef, ReactNode } from "react"
import NavigationIcon from "@/components/NavigationIcon"
import styles from "./view-action.module.css"

type ViewActionProps = (ComponentPropsWithoutRef<"button"> & { href?: never }) | {
  href: string
  children: ReactNode
}

export default function ViewAction({ children = "Ver detalhes", ...props }: ViewActionProps) {
  const content = <><NavigationIcon name="eye" size={16} /><span>{children}</span></>
  if (props.href !== undefined) return <Link href={props.href} className={styles.action}>{content}</Link>
  return <button type="button" {...props} className={styles.action}>{content}</button>
}
