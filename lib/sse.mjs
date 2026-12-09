// 서버가 보내는 SSE(text/event-stream)를 청크 경계와 상관없이 나눠 주는 파서.
// WHATWG 규칙: 줄바꿈은 \n, \r\n, \r 모두. 빈 줄에서 한 프레임이 끝난다.

export class SseParser {
  constructor() {
    this.buf = '';
    this.event = '';
    this.data = [];
    this.hasData = false;
    this.id = null;
    this.retry = null;
    this.pendingCR = false;
  }

  /** 청크를 넣고, 이번에 완성된 프레임 배열을 돌려준다. */
  push(chunk) {
    this.buf += String(chunk || '');
    const frames = [];
    if (this.pendingCR) {
      this.pendingCR = false;
      if (this.buf.startsWith('\n')) this.buf = this.buf.slice(1);
    }
    for (;;) {
      const idx = this.buf.search(/[\r\n]/);
      if (idx === -1) break;
      let width = 1;
      const crAtEnd = this.buf[idx] === '\r' && idx + 1 >= this.buf.length;
      if (this.buf[idx] === '\r' && this.buf[idx + 1] === '\n') width = 2;
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + width);
      const frame = this._line(line);
      if (frame) frames.push(frame);
      if (crAtEnd) {
        // 이 청크가 \r 로 끝났다: 다음 청크가 \n 으로 시작하면 그건 같은 줄바꿈이다
        this.pendingCR = true;
        break;
      }
    }
    return frames;
  }

  _line(line) {
    if (line === '') return this._dispatch();
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.event = value;
    else if (field === 'data') {
      if (this.hasData) this.data.push('\n');
      this.data.push(value);
      this.hasData = true;
    } else if (field === 'id') this.id = value;
    else if (field === 'retry' && /^\d+$/.test(value)) this.retry = Number(value);
    return null;
  }

  _dispatch() {
    const empty = !this.hasData && this.retry === null;
    const event = this.event || 'message';
    const data = this.data.join('');
    const retry = this.retry;
    this.event = '';
    this.data = [];
    this.hasData = false;
    this.retry = null;
    if (empty) return null;
    return { event, data, id: this.id, retry };
  }
}
