// Tiny dependency-free SVG line chart.
interface Props {
  data: number[];
  width?: number;
  height?: number;
  up?: boolean;
  fill?: boolean;
}

export default function Sparkline({ data, width = 120, height = 36, up, fill = false }: Props) {
  if (data.length < 2) return <svg width={width} height={height} />;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pts = data.map((v, i) => [(i / (data.length - 1)) * width, height - 2 - ((v - min) / span) * (height - 4)]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const rising = up ?? data[data.length - 1] >= data[0];
  const color = rising ? "var(--up)" : "var(--down)";
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden>
      {fill && <path d={`${line}L${width},${height}L0,${height}Z`} fill={color} opacity={0.12} />}
      <path d={line} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
