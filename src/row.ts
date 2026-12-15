import { tolerance } from "./model.js"

// Keep sparse terms in insertion order. Cloning packed arrays avoids
// rebuilding a hash table per equation when branching a snapshot.
export class Row {
  value: number
  ids: number[] = []
  coefficients: number[] = []
  private index: Map<number, number> | undefined
  private scans = 0

  constructor(value = 0) {
    this.value = value
  }

  copy() {
    const row = new Row(this.value)
    row.ids = this.ids.slice()
    row.coefficients = this.coefficients.slice()
    return row
  }

  // Scan short rows directly. Index wide rows on demand so accumulating
  // long expressions doesn't require a scan for every added term. Wait
  // for repeated lookups to avoid rebuilding the index on every pivot.
  private position(id: number) {
    if (!this.index) {
      if (this.ids.length < 64 || this.scans++ < 16) return this.ids.indexOf(id)
      this.index = new Map()
      for (let i = 0; i < this.ids.length; i++) this.index.set(this.ids[i], i)
    }
    return this.index.get(id) ?? -1
  }

  get(id: number) {
    const i = this.position(id)
    return i < 0 ? undefined : this.coefficients[i]
  }

  private removeAt(i: number) {
    this.index = undefined
    this.scans = 0
    if (i === this.ids.length - 1) {
      this.ids.pop()
      this.coefficients.pop()
    } else {
      this.ids.splice(i, 1)
      this.coefficients.splice(i, 1)
    }
  }

  drop(id: number) {
    const i = this.position(id)
    if (i >= 0) this.removeAt(i)
  }

  // Only for symbols known to be absent.
  append(id: number, n: number) {
    this.index?.set(id, this.ids.length)
    this.ids.push(id)
    this.coefficients.push(n)
  }

  term(id: number, n: number) {
    const i = this.position(id)
    const value = i < 0 ? n : this.coefficients[i] + n
    if (Math.abs(value) < tolerance) {
      if (i >= 0) this.removeAt(i)
    } else if (i < 0) this.append(id, value)
    else this.coefficients[i] = value
  }

  add(source: Row, scale: number) {
    this.value += source.value * scale
    for (let i = 0; i < source.ids.length; i++)
      this.term(source.ids[i], source.coefficients[i] * scale)
  }

  substitute(id: number, basic: Row) {
    const i = this.position(id)
    if (i < 0) return
    const n = this.coefficients[i]
    this.removeAt(i)
    this.add(basic, n)
  }

  isolate(id: number) {
    const i = this.position(id)
    const scale = -1 / this.coefficients[i]
    this.removeAt(i)
    if (scale === 1) return
    this.value *= scale
    for (let j = 0; j < this.ids.length; j++) this.coefficients[j] *= scale
  }
}
