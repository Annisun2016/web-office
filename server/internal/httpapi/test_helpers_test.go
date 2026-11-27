package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
)

func encodeToBuffer(buf *bytes.Buffer, payload any) error {
	return json.NewEncoder(buf).Encode(payload)
}

func decodeEnvelopeStream(reader io.Reader, target *rawEnvelope) error {
	return json.NewDecoder(reader).Decode(target)
}
