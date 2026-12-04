/**
 * The vocabulary the tools check filters against: the format's, and that of the project's official plugins (spec §14),
 * which `ouaf preview` installs too. A filter that uses a third-party plugin's types is checked as far as the format
 * allows (its layers are reported as not checked).
 */
import { CARICATURE_CONTRIBUTION } from '@ouaf/caricature/vocabulary'
import { createRegistry, extendRegistry, type SpecRegistry } from '@ouaf/spec'

/** A registry with the vocabulary of the official plugins. */
export function officialRegistry(): SpecRegistry {
  const reg = createRegistry()
  extendRegistry(reg, CARICATURE_CONTRIBUTION, { official: true })
  return reg
}
