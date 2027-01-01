package api

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
)

// maxPictureSide is twice what the app makes of a photo before it sends it. A small
// file can unpack to hundreds of megabytes on every screen that shows it.
const maxPictureSide = 4096

var errPictureUnreadable = errors.New("could not read this photo")

// pictureSize reads the dimensions from the start of a picture, without unpacking it.
func pictureSize(picture io.Reader) (width, height int, err error) {
	head := make([]byte, 30)
	n, err := io.ReadFull(picture, head)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
		return 0, 0, errPictureUnreadable
	}
	if n == len(head) && string(head[:4]) == "RIFF" && string(head[8:12]) == "WEBP" {
		return webpSize(head)
	}
	config, _, err := image.DecodeConfig(io.MultiReader(bytes.NewReader(head[:n]), picture))
	if err != nil {
		return 0, 0, errPictureUnreadable
	}
	return config.Width, config.Height, nil
}

// webpSize reads the first chunk, which Go's own image package does not know.
func webpSize(head []byte) (width, height int, err error) {
	switch string(head[12:16]) {
	case "VP8 ":
		return int(binary.LittleEndian.Uint16(head[26:]) & 0x3fff), int(binary.LittleEndian.Uint16(head[28:]) & 0x3fff), nil
	case "VP8L":
		bits := binary.LittleEndian.Uint32(head[21:])
		return int(bits&0x3fff) + 1, int(bits>>14&0x3fff) + 1, nil
	case "VP8X":
		side := func(b []byte) int { return (int(b[0]) | int(b[1])<<8 | int(b[2])<<16) + 1 }
		return side(head[24:]), side(head[27:]), nil
	}
	return 0, 0, errPictureUnreadable
}
