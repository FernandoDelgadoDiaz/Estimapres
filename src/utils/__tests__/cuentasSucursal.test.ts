import { afterEach, describe, expect, it, vi } from 'vitest'
import { aplicarSucursalDeCuenta, getSucursalActual, setSucursalActual, sucursalDeCuenta, sucursalFija } from '../sucursal'

describe('AH2-078: cuentas por sucursal', () => {
  afterEach(() => vi.unstubAllGlobals())
  const almacen = () => {
    const m = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) })
  }

  it('reconoce supervisor<código>@aliadaapps.com y nada más', () => {
    expect(sucursalDeCuenta('supervisor072@aliadaapps.com')).toBe('072')
    expect(sucursalDeCuenta('Supervisor183@AliadaApps.com')).toBe('183')
    for (const e of ['supervisor072@aliada.com', 'supervisor072@aliadaapps.com.ar', 'otro072@aliadaapps.com', 'supervisor@aliadaapps.com', 'supervisor0/72@aliadaapps.com', '', null, undefined])
      expect(sucursalDeCuenta(e)).toBeNull()
  })

  it('la cuenta de sucursal fija su sucursal; la del propietario conserva la que eligió', () => {
    almacen()
    setSucursalActual('043')
    aplicarSucursalDeCuenta('supervisor072@aliadaapps.com')
    expect(getSucursalActual()).toBe('072')
    expect(sucursalFija()).toBe('072')
    setSucursalActual('999')
    expect(getSucursalActual()).toBe('072')
    aplicarSucursalDeCuenta('propietario@ejemplo.com')
    expect(sucursalFija()).toBeNull()
    expect(getSucursalActual()).toBe('999')
  })
})
