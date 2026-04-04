// Blinky — LED blinker with configurable period
// Toggles the LED output every HALF_PERIOD clock cycles.

module blinky #(
  parameter HALF_PERIOD = 5
)(
  input  wire clk,
  input  wire rst,
  output reg  led
);

  reg [31:0] counter;

  always @(posedge clk) begin
    if (rst) begin
      counter <= 0;
      led     <= 0;
    end else if (counter == HALF_PERIOD - 1) begin
      counter <= 0;
      led     <= ~led;
    end else begin
      counter <= counter + 1;
    end
  end

endmodule
