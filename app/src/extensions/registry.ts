import { proxmox } from './proxmox'
import type { Extension } from './types'

export const extensions: readonly Extension[] = [proxmox]

export function extensionById(id: string): Extension | undefined {
  return extensions.find((e) => e.id === id)
}
