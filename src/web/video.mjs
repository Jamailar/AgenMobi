// A short JSON header keeps Tango's H.264 payload binary; no base64 or server-side transcoding.
export function encodeFrame(stream, { packet, rotation, revision }) {
  const header = Buffer.from(JSON.stringify({ stream, rotation, revision, type: packet.type, keyframe: packet.keyframe }));
  const size = Buffer.alloc(2);
  size.writeUInt16BE(header.length);
  return Buffer.concat([size, header, packet.data]);
}

export function videoBridge(socket) {
  let sequence = 0;
  const ports = new Map();
  function sendVideo(deviceId, generation, port) {
    if (socket.readyState !== 1) return false;
    const stream = ++sequence;
    ports.set(stream, port);
    port.once('close', () => {
      ports.delete(stream);
      if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'end', stream }));
    });
    port.on('message', message => {
      if (socket.readyState !== 1 || socket.bufferedAmount > 6 * 1024 * 1024) {
        port.close();
        return;
      }
      // The capture loop has one pending packet per screen. Release it on transport
      // drain, not after a full network round trip per frame.
      socket.send(encodeFrame(stream, message), error => {
        if (error) port.close();
        else port.postMessage({ ack: message.id });
      });
    });
    socket.send(JSON.stringify({ type: 'video', stream, deviceId, generation }));
    return true;
  }
  return {
    sendVideo,
    ready(stream) { ports.get(stream)?.postMessage({ ready: true }); },
    close() { for (const port of ports.values()) port.close(); ports.clear(); },
  };
}
