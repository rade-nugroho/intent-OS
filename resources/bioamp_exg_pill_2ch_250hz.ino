// BioAmp EXG Pill (Upside Down Labs) · 2-Channel 250 Hz EEG Serial Streamer for Brainmaxxing (brainhub)
// Wiring:
//   Channel 1 (O1) -> A0
//   Channel 2 (O2) -> A1
//   VCC -> 5V, GND -> GND (use isolated battery/USB isolator for human EEG safety!)
//
// Emits: `<seq>,<adc_ch1>,<adc_ch2>\n` at 250 Hz (4000 us period) over 115200 baud.
// Run on macOS:
//   python3 -m brainhub --bioamp-port /dev/cu.usbmodem1101

constexpr unsigned long SAMPLE_INTERVAL_US = 4000; // 250 Hz
constexpr int CH1_PIN = A0;
constexpr int CH2_PIN = A1;

unsigned long nextSampleUs = 0;
unsigned long seq = 0;

void setup() {
  Serial.begin(115200);
  analogReference(DEFAULT);
  nextSampleUs = micros();
}

void loop() {
  unsigned long now = micros();
  if ((long)(now - nextSampleUs) >= 0) {
    nextSampleUs += SAMPLE_INTERVAL_US;
    int ch1 = analogRead(CH1_PIN);
    int ch2 = analogRead(CH2_PIN);
    Serial.print(seq++);
    Serial.print(',');
    Serial.print(ch1);
    Serial.print(',');
    Serial.println(ch2);
  }
}
