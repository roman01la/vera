// Simple UART Transmitter (8N1)
// Sends 8 data bits, no parity, 1 stop bit.
// Set CLKS_PER_BIT = clock_freq / baud_rate.

module uart_tx #(
  parameter CLKS_PER_BIT = 87  // 10 MHz / 115200 baud
)(
  input  wire       clk,
  input  wire       rst,
  input  wire [7:0] tx_data,
  input  wire       tx_start,
  output reg        tx_out,
  output reg        tx_busy
);

  localparam IDLE  = 2'd0,
             START = 2'd1,
             DATA  = 2'd2,
             STOP  = 2'd3;

  reg [1:0]  state;
  reg [15:0] clk_cnt;
  reg [2:0]  bit_idx;
  reg [7:0]  shift_reg;

  always @(posedge clk) begin
    if (rst) begin
      state     <= IDLE;
      tx_out    <= 1'b1;
      tx_busy   <= 1'b0;
      clk_cnt   <= 0;
      bit_idx   <= 0;
      shift_reg <= 0;
    end else begin
      case (state)
        IDLE: begin
          tx_out <= 1'b1;
          if (tx_start) begin
            shift_reg <= tx_data;
            tx_busy   <= 1'b1;
            state     <= START;
            clk_cnt   <= 0;
          end
        end
        START: begin
          tx_out <= 1'b0;  // start bit
          if (clk_cnt == CLKS_PER_BIT - 1) begin
            clk_cnt <= 0;
            bit_idx <= 0;
            state   <= DATA;
          end else
            clk_cnt <= clk_cnt + 1;
        end
        DATA: begin
          tx_out <= shift_reg[bit_idx];
          if (clk_cnt == CLKS_PER_BIT - 1) begin
            clk_cnt <= 0;
            if (bit_idx == 7)
              state <= STOP;
            else
              bit_idx <= bit_idx + 1;
          end else
            clk_cnt <= clk_cnt + 1;
        end
        STOP: begin
          tx_out <= 1'b1;  // stop bit
          if (clk_cnt == CLKS_PER_BIT - 1) begin
            tx_busy <= 1'b0;
            state   <= IDLE;
          end else
            clk_cnt <= clk_cnt + 1;
        end
      endcase
    end
  end

endmodule
