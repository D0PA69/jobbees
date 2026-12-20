export function StaticNeuralBrainCrest() {
  return (
    <div
      className="neural-brain-fallback"
      role="img"
      aria-label="Static anatomical hollow-triangle brain visualization"
    >
      <picture>
        <source srcSet="/models/brain-static.webp" type="image/webp" />
        <img
          src="/models/brain-static.png"
          alt="3D anatomical brain composed of hollow gold, violet, and white-grey triangles"
          className="neural-brain-static-img"
          width={960}
          height={760}
          decoding="async"
        />
      </picture>
    </div>
  );
}
