export function StaticNeuralBrainCrest() {
  return (
    <div
      className="neural-brain-fallback"
      role="img"
      aria-label="Static anatomical hollow-triangle brain visualization"
    >
      <img
        src="/models/brain-static.png"
        alt="3D anatomical brain composed of hollow gold, violet, and white-grey triangles"
        className="neural-brain-static-img"
        decoding="async"
      />
    </div>
  );
}
