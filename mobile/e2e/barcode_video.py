"""Fausse caméra pour Chrome : une vidéo Y4M qui filme le code-barres EAN-13 d'un produit.

Chrome la lit à la place d'une vraie caméra (--use-file-for-fake-video-capture).
"""
import sys
from pathlib import Path

L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"]
G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"]
R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"]
PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"]


def ean13_bits(code: str) -> str:
    d = [int(c) for c in code]
    bits = "101"
    for i, digit in enumerate(d[1:7]):
        bits += (L if PARITY[d[0]][i] == "L" else G)[digit]
    bits += "01010"
    for digit in d[7:13]:
        bits += R[digit]
    return bits + "101"


def write_video(code: str, out: Path, width: int = 640, height: int = 480, module: int = 4) -> Path:
    """Vidéo de 2 s (15 images/s) : le code-barres noir sur fond blanc, au centre."""
    bits = ean13_bits(code)
    x0 = (width - len(bits) * module) // 2
    y_plane = bytearray([235] * (width * height))
    for y in range(height // 4, height * 3 // 4):
        for i, bit in enumerate(bits):
            if bit == "1":
                start = y * width + x0 + i * module
                y_plane[start:start + module] = bytes([16] * module)
    uv = bytes([128] * ((width // 2) * (height // 2)))
    with open(out, "wb") as f:
        f.write(f"YUV4MPEG2 W{width} H{height} F15:1 Ip A1:1 C420jpeg\n".encode())
        for _ in range(30):
            f.write(b"FRAME\n" + bytes(y_plane) + uv + uv)
    return out


if __name__ == "__main__":
    print(write_video(sys.argv[1], Path(sys.argv[2])))
