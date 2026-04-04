// PWM Signal Generator
// Generates a pulse-width-modulated output.
// Useful for motor/ESC control in drone applications.

module pwm_generator #(
  parameter WIDTH = 8  // resolution in bits
)(
  input  wire             clk,
  input  wire             rst,
  input  wire [WIDTH-1:0] duty,    // duty cycle (0 = off, max = fully on)
  output reg              pwm_out
);

  reg [WIDTH-1:0] counter;

  always @(posedge clk) begin
    if (rst) begin
      counter <= 0;
      pwm_out <= 0;
    end else begin
      counter <= counter + 1;
      pwm_out <= (counter < duty) ? 1'b1 : 1'b0;
    end
  end

endmodule
