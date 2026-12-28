/** Opens the camera whose browser label matches the DirectShow device name, or the default one. */
export async function openCamera(deviceName: string, constraints: MediaTrackConstraints = {}): Promise<MediaStream> {
  const devices = await navigator.mediaDevices.enumerateDevices()
  const videos = devices.filter((item) => item.kind === 'videoinput')
  const match = videos.find((item) => item.label && (deviceName.includes(item.label) || item.label.includes(deviceName.split('(')[0].trim())))
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: match ? { ...constraints, deviceId: { exact: match.deviceId } } : Object.keys(constraints).length ? constraints : true,
  })
}
