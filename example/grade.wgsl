// Values are straight RGBA in [0,1]. Executed after the last layer.
fn hfz(pixel:vec4f, uv:vec2f, time:f32, frame:u32)->vec4f {
  let m = smoothstep(0.0, 1.0, uv.x);
  let t = 0.65 + 0.35 * cos(time * 6.283185);
  return vec4f(mix(pixel.rgb, vec3f(1.0)-pixel.rgb, m*t),pixel.a);
}
