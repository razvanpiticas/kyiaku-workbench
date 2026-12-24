/**
 * Turns the colours of an HDR recording into those that every screen shows: BT.709, with bright places pulled in instead of
 * cut off. The only place that does it, so a picture looks the same wherever it is seen.
 */
export const HDR_TO_NORMAL = "zscale=t=linear:npl=100:p=bt709,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
  + ",sidedata=delete:type=MASTERING_DISPLAY_METADATA,sidedata=delete:type=CONTENT_LIGHT_LEVEL"
