import assert from "node:assert/strict"
import { EventEmitter } from "node:events"

// A scripted Socket.IO client: authenticate decides how the server answers.
export class TestSocket extends EventEmitter {
  closed = false
  constructor(readonly authenticate: (payload: any, socket: TestSocket) => void) {
    super()
  }
  override emit(event: string, ...args: any[]): boolean {
    assert.equal(event, "authentication")
    this.authenticate(args[0], this)
    return true
  }
  receive(event: string, payload?: unknown): void {
    super.emit(event, payload)
  }
  connect(): this {
    queueMicrotask(() => {
      if (!this.closed) this.receive("connect")
    })
    return this
  }
  disconnect(): this {
    this.closed = true
    return this
  }
}
