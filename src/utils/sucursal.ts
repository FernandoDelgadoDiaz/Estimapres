// src/utils/sucursal.ts
// Sucursal activa del supervisor. Un mismo usuario puede manejar varias
// sucursales: los datos (semanas, reglas, correcciones, aprendizajes y el
// roster local) se separan por sucursal_id. Cambiar de sucursal recarga la
// app para que todas las capas relean con el nuevo contexto.

export const SUCURSAL_POR_DEFECTO = '091'
const CLAVE_SUCURSAL = 'aliada_sucursal_actual'

const CLAVE_SUCURSAL_FIJA = 'aliada_sucursal_de_cuenta'

/**
 * AH2-078: cuentas por sucursal. Un usuario `supervisor<código>@aliadaapps.com` trabaja solo con su sucursal:
 * la app la fija sola y no deja cambiarla. Las demás cuentas (propietario) eligen la sucursal como siempre.
 */
export const DOMINIO_CUENTAS_SUCURSAL = 'aliadaapps.com'
export function sucursalDeCuenta(email: string | null | undefined): string | null {
  const m = /^supervisor([A-Za-z0-9_-]{1,32})@(.+)$/i.exec(email?.trim() ?? '')
  return m && m[2].toLowerCase() === DOMINIO_CUENTAS_SUCURSAL ? m[1] : null
}

/** Fija (o libera) la sucursal según la cuenta que inició sesión. */
export function aplicarSucursalDeCuenta(email: string | null | undefined): void {
  const fija = sucursalDeCuenta(email)
  try {
    if (fija) localStorage.setItem(CLAVE_SUCURSAL_FIJA, fija)
    else localStorage.removeItem(CLAVE_SUCURSAL_FIJA)
  } catch {
    // sin localStorage: no-op
  }
}

export function sucursalFija(): string | null {
  try {
    return localStorage.getItem(CLAVE_SUCURSAL_FIJA)?.trim() || null
  } catch {
    return null
  }
}

export function getSucursalActual(): string {
  try {
    return sucursalFija() || localStorage.getItem(CLAVE_SUCURSAL)?.trim() || SUCURSAL_POR_DEFECTO
  } catch {
    return SUCURSAL_POR_DEFECTO
  }
}

export function setSucursalActual(sucursal: string): void {
  try {
    localStorage.setItem(CLAVE_SUCURSAL, sucursal.trim() || SUCURSAL_POR_DEFECTO)
  } catch {
    // sin localStorage (tests/SSR): no-op
  }
}

/**
 * Clave de localStorage con namespace por sucursal. La sucursal por defecto
 * conserva las claves históricas (los datos existentes siguen visibles);
 * las demás usan sufijo "::<sucursal>" para no pisarse entre sí.
 */
export function claveConSucursal(base: string): string {
  const s = getSucursalActual()
  return s === SUCURSAL_POR_DEFECTO ? base : `${base}::${s}`
}
