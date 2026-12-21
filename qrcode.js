/**
 * Lightweight, zero-dependency ISO/IEC 18004 QR Code Generator (Byte Mode)
 * Supports QR Versions 1-40 with Error Correction Levels L and M.
 * Designed for local offline rendering of EMVCo QRIS strings in isolir-web.
 */
(function (global) {
    'use strict';

    // Total codewords per version (index 1..40)
    const NUM_RAW_DATA_MODULES = [];
    for (let v = 1; v <= 40; v++) {
        let result = (16 * v + 128) * v + 64;
        if (v >= 2) {
            const numAlign = Math.floor(v / 7) + 2;
            result -= (25 * numAlign - 10) * numAlign - 55;
            if (v >= 7) result -= 36;
        }
        NUM_RAW_DATA_MODULES[v] = result;
    }

    // ECC codewords per block for L (0) and M (1), index 1..40
    const ECC_CODEWORDS_PER_BLOCK = {
        L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
        M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28]
    };

    // Number of EC blocks for L and M, index 1..40
    const NUM_ERROR_CORRECTION_BLOCKS = {
        L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
        M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49]
    };

    // Format bits for ECC level
    const ECC_FORMAT_BITS = { L: 1, M: 0 };

    function getNumDataCodewords(ver, ecl) {
        return Math.floor(NUM_RAW_DATA_MODULES[ver] / 8) -
            ECC_CODEWORDS_PER_BLOCK[ecl][ver] * NUM_ERROR_CORRECTION_BLOCKS[ecl][ver];
    }

    function toUtf8Bytes(str) {
        if (typeof TextEncoder !== 'undefined') {
            return Array.from(new TextEncoder().encode(str));
        }
        const utf8 = unescape(encodeURIComponent(str));
        const bytes = [];
        for (let i = 0; i < utf8.length; i++) bytes.push(utf8.charCodeAt(i));
        return bytes;
    }

    function reedSolomonMultiply(x, y) {
        let z = 0;
        for (let i = 7; i >= 0; i--) {
            z = (z << 1) ^ ((z >>> 7) * 0x11D);
            z ^= ((y >>> i) & 1) * x;
        }
        return z;
    }

    function reedSolomonComputeDivisor(degree) {
        const result = new Array(degree).fill(0);
        result[degree - 1] = 1;
        let root = 1;
        for (let i = 0; i < degree; i++) {
            for (let j = 0; j < degree; j++) {
                result[j] = reedSolomonMultiply(result[j], root);
                if (j + 1 < degree) result[j] ^= result[j + 1];
            }
            root = reedSolomonMultiply(root, 0x02);
        }
        return result;
    }

    function reedSolomonComputeRemainder(data, divisor) {
        const result = new Array(divisor.length).fill(0);
        for (let i = 0; i < data.length; i++) {
            const factor = data[i] ^ result.shift();
            result.push(0);
            for (let j = 0; j < divisor.length; j++) {
                result[j] ^= reedSolomonMultiply(divisor[j], factor);
            }
        }
        return result;
    }

    function getAlignmentPatternPositions(ver) {
        if (ver === 1) return [];
        const numAlign = Math.floor(ver / 7) + 2;
        const step = (ver === 32) ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
        const result = [6];
        for (let pos = ver * 4 + 10; result.length < numAlign; pos -= step) {
            result.splice(1, 0, pos);
        }
        return result;
    }

    function appendBits(val, len, bb) {
        for (let i = len - 1; i >= 0; i--) {
            bb.push((val >>> i) & 1);
        }
    }

    function generateMatrix(text, preferredEcl) {
        const ecl = (preferredEcl === 'L' || preferredEcl === 'M') ? preferredEcl : 'M';
        const dataBytes = toUtf8Bytes(text);

        // Find smallest version that fits
        let version = -1;
        let dataCapacityBits = 0;
        let usedEcl = ecl;
        const levelsToTry = ecl === 'M' ? ['M', 'L'] : ['L'];

        for (let li = 0; li < levelsToTry.length && version === -1; li++) {
            const tryEcl = levelsToTry[li];
            for (let v = 1; v <= 40; v++) {
                const capBits = getNumDataCodewords(v, tryEcl) * 8;
                const charCountBits = v <= 9 ? 8 : 16;
                const requiredBits = 4 + charCountBits + dataBytes.length * 8;
                if (requiredBits <= capBits) {
                    version = v;
                    dataCapacityBits = capBits;
                    usedEcl = tryEcl;
                    break;
                }
            }
        }

        if (version === -1) {
            throw new Error('Data too long for QR code');
        }

        // Build data bit stream (Byte mode = 0100)
        const bb = [];
        appendBits(0x4, 4, bb);
        appendBits(dataBytes.length, version <= 9 ? 8 : 16, bb);
        for (let i = 0; i < dataBytes.length; i++) {
            appendBits(dataBytes[i], 8, bb);
        }

        // Terminator & padding to byte boundary
        appendBits(0, Math.min(4, dataCapacityBits - bb.length), bb);
        appendBits(0, (8 - (bb.length % 8)) % 8, bb);

        // Pad bytes 0xEC, 0x11 alternating
        for (let padByte = 0xEC; bb.length < dataCapacityBits; padByte ^= 0xEC ^ 0x11) {
            appendBits(padByte, 8, bb);
        }

        // Convert bits to codewords
        const dataCodewords = new Array(bb.length / 8).fill(0);
        for (let i = 0; i < bb.length; i++) {
            dataCodewords[i >>> 3] |= bb[i] << (7 - (i & 7));
        }

        // Add ECC & interleave blocks
        const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[usedEcl][version];
        const blockEccLen = ECC_CODEWORDS_PER_BLOCK[usedEcl][version];
        const rawCodewords = Math.floor(NUM_RAW_DATA_MODULES[version] / 8);
        const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
        const shortBlockLen = Math.floor(rawCodewords / numBlocks);

        const blocks = [];
        const rsDiv = reedSolomonComputeDivisor(blockEccLen);
        let k = 0;
        for (let i = 0; i < numBlocks; i++) {
            const datLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1);
            const dat = dataCodewords.slice(k, k + datLen);
            k += datLen;
            const ecc = reedSolomonComputeRemainder(dat, rsDiv);
            if (i < numShortBlocks) dat.push(0);
            blocks.push(dat.concat(ecc));
        }

        const allCodewords = [];
        for (let i = 0; i < blocks[0].length; i++) {
            for (let j = 0; j < blocks.length; j++) {
                if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) {
                    allCodewords.push(blocks[j][i]);
                }
            }
        }

        // Initialize grid
        const size = version * 4 + 17;
        const modules = [];
        const isFunction = [];
        for (let y = 0; y < size; y++) {
            modules.push(new Array(size).fill(false));
            isFunction.push(new Array(size).fill(false));
        }

        function setFunctionModule(x, y, isDark) {
            modules[y][x] = isDark;
            isFunction[y][x] = true;
        }

        function drawFinderPattern(cx, cy) {
            for (let dy = -4; dy <= 4; dy++) {
                for (let dx = -4; dx <= 4; dx++) {
                    const dist = Math.max(Math.abs(dx), Math.abs(dy));
                    const xx = cx + dx;
                    const yy = cy + dy;
                    if (xx >= 0 && xx < size && yy >= 0 && yy < size) {
                        setFunctionModule(xx, yy, dist !== 2 && dist !== 4);
                    }
                }
            }
        }

        function drawAlignmentPattern(cx, cy) {
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    setFunctionModule(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
                }
            }
        }

        function drawFormatBits(mask) {
            const data = (ECC_FORMAT_BITS[usedEcl] << 3) | mask;
            let rem = data;
            for (let i = 0; i < 10; i++) {
                rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
            }
            const bits = ((data << 10) | rem) ^ 0x5412;

            for (let i = 0; i <= 5; i++) setFunctionModule(8, i, ((bits >>> i) & 1) !== 0);
            setFunctionModule(8, 7, ((bits >>> 6) & 1) !== 0);
            setFunctionModule(8, 8, ((bits >>> 7) & 1) !== 0);
            setFunctionModule(7, 8, ((bits >>> 8) & 1) !== 0);
            for (let i = 9; i < 15; i++) setFunctionModule(14 - i, 8, ((bits >>> i) & 1) !== 0);

            for (let i = 0; i < 8; i++) setFunctionModule(size - 1 - i, 8, ((bits >>> i) & 1) !== 0);
            for (let i = 8; i < 15; i++) setFunctionModule(8, size - 15 + i, ((bits >>> i) & 1) !== 0);
            setFunctionModule(8, size - 8, true);
        }

        function drawVersionBits() {
            if (version < 7) return;
            let rem = version;
            for (let i = 0; i < 12; i++) {
                rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
            }
            const bits = (version << 12) | rem;
            for (let i = 0; i < 18; i++) {
                const bit = ((bits >>> i) & 1) !== 0;
                const a = size - 11 + (i % 3);
                const b = Math.floor(i / 3);
                setFunctionModule(a, b, bit);
                setFunctionModule(b, a, bit);
            }
        }

        // Draw function patterns
        for (let i = 0; i < size; i++) {
            setFunctionModule(6, i, i % 2 === 0);
            setFunctionModule(i, 6, i % 2 === 0);
        }
        drawFinderPattern(3, 3);
        drawFinderPattern(size - 4, 3);
        drawFinderPattern(3, size - 4);

        const alignPos = getAlignmentPatternPositions(version);
        for (let i = 0; i < alignPos.length; i++) {
            for (let j = 0; j < alignPos.length; j++) {
                if (!((i === 0 && j === 0) || (i === 0 && j === alignPos.length - 1) || (i === alignPos.length - 1 && j === 0))) {
                    drawAlignmentPattern(alignPos[i], alignPos[j]);
                }
            }
        }
        drawFormatBits(0);
        drawVersionBits();

        // Draw codewords in zig-zag order
        let bitIdx = 0;
        for (let right = size - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (let vert = 0; vert < size; vert++) {
                for (let j = 0; j < 2; j++) {
                    const x = right - j;
                    const upward = ((right + 1) & 2) === 0;
                    const y = upward ? size - 1 - vert : vert;
                    if (!isFunction[y][x] && bitIdx < allCodewords.length * 8) {
                        modules[y][x] = ((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
                        bitIdx++;
                    }
                }
            }
        }

        // Masking & penalty scoring
        function applyMask(mask) {
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    let invert = false;
                    switch (mask) {
                        case 0: invert = (x + y) % 2 === 0; break;
                        case 1: invert = y % 2 === 0; break;
                        case 2: invert = x % 3 === 0; break;
                        case 3: invert = (x + y) % 3 === 0; break;
                        case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
                        case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
                        case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
                        case 7: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
                    }
                    if (!isFunction[y][x] && invert) {
                        modules[y][x] = !modules[y][x];
                    }
                }
            }
        }

        function getPenaltyScore() {
            let result = 0;
            // Adjacent modules in row/col
            for (let y = 0; y < size; y++) {
                let runColor = false;
                let runX = 0;
                for (let x = 0; x < size; x++) {
                    if (modules[y][x] === runColor) {
                        runX++;
                        if (runX === 5) result += 3;
                        else if (runX > 5) result++;
                    } else {
                        runColor = modules[y][x];
                        runX = 1;
                    }
                }
            }
            for (let x = 0; x < size; x++) {
                let runColor = false;
                let runY = 0;
                for (let y = 0; y < size; y++) {
                    if (modules[y][x] === runColor) {
                        runY++;
                        if (runY === 5) result += 3;
                        else if (runY > 5) result++;
                    } else {
                        runColor = modules[y][x];
                        runY = 1;
                    }
                }
            }
            // 2x2 blocks
            for (let y = 0; y < size - 1; y++) {
                for (let x = 0; x < size - 1; x++) {
                    const c = modules[y][x];
                    if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) {
                        result += 3;
                    }
                }
            }
            // Dark/light balance
            let dark = 0;
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    if (modules[y][x]) dark++;
                }
            }
            const total = size * size;
            const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
            result += Math.max(0, k) * 10;
            return result;
        }

        let bestMask = 0;
        let minPenalty = Infinity;
        for (let m = 0; m < 8; m++) {
            applyMask(m);
            drawFormatBits(m);
            const penalty = getPenaltyScore();
            if (penalty < minPenalty) {
                minPenalty = penalty;
                bestMask = m;
            }
            applyMask(m); // Unapply
        }
        applyMask(bestMask);
        drawFormatBits(bestMask);

        return { version, size, ecl: usedEcl, mask: bestMask, modules };
    }

    function renderToCanvas(canvas, text, options) {
        const opts = options || {};
        const pixelSize = opts.size || 240;
        const quietZone = opts.quietZone != null ? opts.quietZone : 4;
        const darkColor = opts.darkColor || '#0f172a';
        const lightColor = opts.lightColor || '#ffffff';
        const qr = generateMatrix(text, opts.ecl || 'M');

        const totalModules = qr.size + quietZone * 2;
        const scale = Math.max(2, Math.floor(pixelSize / totalModules));
        const canvasDim = totalModules * scale;

        canvas.width = canvasDim;
        canvas.height = canvasDim;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = lightColor;
        ctx.fillRect(0, 0, canvasDim, canvasDim);

        ctx.fillStyle = darkColor;
        for (let y = 0; y < qr.size; y++) {
            for (let x = 0; x < qr.size; x++) {
                if (qr.modules[y][x]) {
                    ctx.fillRect((x + quietZone) * scale, (y + quietZone) * scale, scale, scale);
                }
            }
        }
        return qr;
    }

    global.IsolirQR = {
        generateMatrix: generateMatrix,
        renderToCanvas: renderToCanvas
    };
})(typeof window !== 'undefined' ? window : globalThis);
