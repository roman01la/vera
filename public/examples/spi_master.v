// Basic SPI Master (Mode 0: CPOL=0, CPHA=0)
// Transmits 8 bits MSB-first on each transaction.

module spi_master #(
  parameter CLK_DIV = 4  // SPI clock = sys_clk / (2 * CLK_DIV)
)(
  input  wire       clk,
  input  wire       rst,
  input  wire [7:0] tx_data,
  input  wire       start,
  output reg  [7:0] rx_data,
  output reg        done,
  output reg        sclk,
  output reg        mosi,
  input  wire       miso,
  output reg        cs_n
);

  reg [15:0] clk_cnt;
  reg [2:0]  bit_idx;
  reg [7:0]  shift_out;
  reg [7:0]  shift_in;
  reg        active;

  always @(posedge clk) begin
    if (rst) begin
      sclk      <= 0;
      mosi      <= 0;
      cs_n      <= 1;
      done      <= 0;
      active    <= 0;
      clk_cnt   <= 0;
      bit_idx   <= 0;
      shift_out <= 0;
      shift_in  <= 0;
      rx_data   <= 0;
    end else if (!active) begin
      done <= 0;
      if (start) begin
        active    <= 1;
        shift_out <= tx_data;
        shift_in  <= 0;
        bit_idx   <= 7;
        cs_n      <= 0;
        sclk      <= 0;
        clk_cnt   <= 0;
        mosi      <= tx_data[7];
      end
    end else begin
      if (clk_cnt == CLK_DIV - 1) begin
        clk_cnt <= 0;
        if (!sclk) begin
          // Rising edge: sample MISO
          sclk <= 1;
          shift_in <= {shift_in[6:0], miso};
        end else begin
          // Falling edge: shift out next bit
          sclk <= 0;
          if (bit_idx == 0) begin
            active  <= 0;
            cs_n    <= 1;
            done    <= 1;
            rx_data <= {shift_in[6:0], miso};
          end else begin
            bit_idx   <= bit_idx - 1;
            mosi      <= shift_out[bit_idx - 1];
          end
        end
      end else begin
        clk_cnt <= clk_cnt + 1;
      end
    end
  end

endmodule
