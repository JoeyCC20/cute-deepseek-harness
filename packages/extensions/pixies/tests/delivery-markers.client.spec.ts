/** Stripping the machine-only delivery markers from what the transcript shows. */
import { describe, expect, it } from 'vitest'
import { setDeliveryMarkers, stripDeliveryMarkers } from '../src/client/delivery-markers.ts'

describe('stripDeliveryMarkers', () => {
  it('leaves text alone until main relays the marker names', () => {
    setDeliveryMarkers(undefined)
    expect(stripDeliveryMarkers('你好<<pixies:delivery=speakable>>')).toBe('你好<<pixies:delivery=speakable>>')
  })

  it('removes every configured marker and trims the result', () => {
    setDeliveryMarkers({ delivery: 'pixies:delivery', urgency: 'pixies:urgency' })
    expect(stripDeliveryMarkers('今天晴。\n\n<<pixies:delivery=speakable>>\n<<pixies:urgency=next>>'))
      .toBe('今天晴。')
    expect(stripDeliveryMarkers('a<<pixies:urgency=now>>b<<pixies:delivery=raw>>c')).toBe('abc')
  })

  it('keeps look-alike text that is not a configured marker', () => {
    setDeliveryMarkers({ delivery: 'pixies:delivery', urgency: 'pixies:urgency' })
    expect(stripDeliveryMarkers('<<other=1>> 保留')).toBe('<<other=1>> 保留')
  })
})
