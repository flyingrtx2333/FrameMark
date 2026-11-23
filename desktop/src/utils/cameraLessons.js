export const cameraLessons = [
  { id: 'pan', name: '横摇', type: '原地转向', action: '机位不动，朝右转。', cue: '从左边的人扫到右边的人；俯视图里，相机没挪地方。', compare: 'truck',
    prompt: '固定机位，保持焦距，起幅对准校门左侧的女孩。镜头用 2.5 秒平稳向右摇，落在右侧推着自行车的妈妈身上，停住。' },
  { id: 'truck', name: '横移', type: '移动机位', action: '相机往右平移，朝向不变。', cue: '看近处短桩和远处校门：短桩横向滑得更快。', compare: 'pan',
    prompt: '固定焦距，相机用 2.5 秒平稳向右横移，始终朝向校门。起幅看见女孩，近处短桩向左掠过，落幅让右侧的妈妈进入画面。' },
  { id: 'whip', name: '甩镜', type: '原地转向', action: '和横摇一样，只是转得很快。', cue: '先看清女孩，再快速扫过，中间短暂模糊，停在妈妈身上。', compare: 'pan',
    prompt: '先稳拍校门左侧的女孩。她听见铃声时，镜头迅速向右甩到推着自行车的妈妈；掠过时短暂出现方向性运动模糊，落幅停稳、画面清晰。' },
  { id: 'tilt', name: '上下摇', type: '原地转向', action: '机位高度不变，抬起镜头。', cue: '像站在原地抬头：画面沿着人物往上看到门楣。', compare: 'rise',
    prompt: '固定机位和焦距，起幅对准校门前女孩脚边的地面。用 2.5 秒向上摇，掠过女孩，停在校门门楣。' },
  { id: 'push', name: '推进', type: '移动机位', action: '相机靠近，焦距不变。', cue: '人物变大，前后物体的比例也变了；不是整幅画面一起放大。', compare: 'zoom',
    prompt: '从女孩的中远景起，镜头保持焦距，沿她正前方用 2.5 秒缓慢向前推进。女孩在画面中逐渐变大，背景相对后退，落幅停在她的中景。' },
  { id: 'pull', name: '拉远', type: '移动机位', action: '相机后退，焦距不变。', cue: '人物变小，旁边的人和周围的空间逐渐进画。', compare: 'push',
    prompt: '从女孩的中景起，保持焦距，相机用 2.5 秒平稳后退，逐步带出女孩身旁的妈妈和她们背后的校门，停在双人远景。' },
  { id: 'follow', name: '跟拍', type: '跟随主体', action: '人往右走，相机同速跟上。', cue: '女孩在画里的位置大致不变，校门和短桩则向左滑。', compare: 'truck',
    prompt: '女孩沿校门前的人行道向右走。相机从侧面同速向右跟拍，保持距离、机位高度和焦距，让她一直留在画面中央。跟到她停步，镜头也停。' },
  { id: 'orbit', name: '环绕', type: '移动并转向', action: '相机走弧线，镜头一直朝着女孩。', cue: '女孩基本留在中央，但能看到她的侧面，后面的校门也换了角度。', compare: 'truck',
    prompt: '起幅正对校门前的女孩，相机用 2.5 秒向右沿弧线绕行约 35 度，保持距离和焦距，始终把女孩放在画面中央，停在她的斜侧面。' },
  { id: 'rise', name: '升镜', type: '移动机位', action: '整台相机升高，镜头不抬头。', cue: '看机位高度：人和门的位置往下滑，但相机一直平视。', compare: 'tilt',
    prompt: '从女孩身前的低机位平视起，保持镜头朝向和焦距，用 2.5 秒垂直升高机位。随着机位升高，带出校门上方，停在较高的平视机位。' },
  { id: 'zoom', name: '变焦放大', type: '改变焦距', action: '相机不动，把画面放大。', cue: '同一个视点里，人物和远处背景一起放大。', compare: 'push',
    prompt: '相机固定在原位，朝向不变。用 2.5 秒缓慢增大焦距，从校门前女孩的中远景变成中景；相机不向前移动，最后停稳。' },
  { id: 'fixed', name: '固定镜头', type: '机位不动', action: '相机不动，让人走进画面。', cue: '只动演员。看校门和短桩，它们始终在原来的位置。', compare: 'follow',
    prompt: '固定机位、焦距和构图，先留住校门前的空路，女孩从画面左侧走入，在校门前停下。镜头不跟随，也不推近。' },
]

const defaultPose = { x: 0, y: 1.45, z: 0, yaw: 0, pitch: 0, focal: 590, childX: 0, blur: 0 }
export const lessonDuration = 3.5

export function cameraPose(id, time) {
  const progress = Math.min(1, Math.max(0, (time - 0.45) / 2.5))
  const ease = progress * progress * (3 - 2 * progress)
  const pose = { ...defaultPose }
  if (['tilt', 'push', 'pull', 'follow', 'orbit', 'zoom'].includes(id)) pose.x = -1.9
  if (id === 'pan' || id === 'whip') {
    const swing = id === 'whip' ? Math.min(1, Math.max(0, (time - 1.15) / 0.34)) : ease
    pose.yaw = -0.24 + 0.49 * swing
    if (id === 'whip') pose.blur = 5 * Math.sin(Math.PI * swing)
  }
  if (id === 'truck') pose.x = -1.65 + 3.3 * ease
  if (id === 'tilt') pose.pitch = -0.18 + 0.315 * ease
  if (id === 'push') pose.z = 3.5 * ease
  if (id === 'pull') pose.z = 3.5 * (1 - ease)
  if (id === 'follow') {
    pose.childX = -3 + 4.4 * ease
    pose.x += pose.childX
  }
  if (id === 'fixed') pose.childX = -7.8 + 7.8 * ease
  if (id === 'orbit') {
    pose.yaw = -0.62 * ease
    pose.x -= 8 * Math.sin(pose.yaw)
    pose.z = 8 - 8 * Math.cos(pose.yaw)
  }
  if (id === 'rise') pose.y = 0.55 + 2.25 * ease
  if (id === 'zoom') pose.focal *= 1 + 0.78 * ease
  return pose
}
