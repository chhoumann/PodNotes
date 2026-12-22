/** A repeatable random number from 0 to 1, for drawn waveforms. @param {number} n */
export const noise = (n) => {
	const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
	return x - Math.floor(x);
};
