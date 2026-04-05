// Multi-channel pipelined processor — designed for multi-threaded simulation.
// 8 independent processing channels, each with a 4-stage pipeline.
// Channels don't interact — Verilator can partition them into separate MTasks.

module multi_pipe(
    input wire clk,
    input wire rst,
    output reg [7:0] result_0,
    output reg [7:0] result_1,
    output reg [7:0] result_2,
    output reg [7:0] result_3,
    output reg [7:0] result_4,
    output reg [7:0] result_5,
    output reg [7:0] result_6,
    output reg [7:0] result_7
);

    // Channel 0
    reg [7:0] ch0_s1, ch0_s2, ch0_s3;
    reg [15:0] ch0_acc;
    always @(posedge clk) begin
        if (rst) begin
            ch0_s1 <= 0; ch0_s2 <= 0; ch0_s3 <= 0; ch0_acc <= 0; result_0 <= 0;
        end else begin
            ch0_s1 <= ch0_acc[7:0] ^ 8'hA5;
            ch0_s2 <= ch0_s1 + ch0_s1[3:0];
            ch0_s3 <= ch0_s2 * ch0_s2[3:0];
            ch0_acc <= ch0_acc + {8'b0, ch0_s3};
            result_0 <= ch0_acc[15:8] ^ ch0_s3;
        end
    end

    // Channel 1
    reg [7:0] ch1_s1, ch1_s2, ch1_s3;
    reg [15:0] ch1_acc;
    always @(posedge clk) begin
        if (rst) begin
            ch1_s1 <= 0; ch1_s2 <= 0; ch1_s3 <= 0; ch1_acc <= 0; result_1 <= 0;
        end else begin
            ch1_s1 <= ch1_acc[7:0] ^ 8'h3C;
            ch1_s2 <= ch1_s1 + ch1_s1[5:2];
            ch1_s3 <= ch1_s2 * ch1_s2[3:0];
            ch1_acc <= ch1_acc + {8'b0, ch1_s3};
            result_1 <= ch1_acc[15:8] ^ ch1_s3;
        end
    end

    // Channel 2
    reg [7:0] ch2_s1, ch2_s2, ch2_s3;
    reg [15:0] ch2_acc;
    always @(posedge clk) begin
        if (rst) begin
            ch2_s1 <= 0; ch2_s2 <= 0; ch2_s3 <= 0; ch2_acc <= 0; result_2 <= 0;
        end else begin
            ch2_s1 <= ch2_acc[7:0] ^ 8'h5A;
            ch2_s2 <= ch2_s1 - ch2_s1[2:0];
            ch2_s3 <= ch2_s2 * ch2_s2[5:2];
            ch2_acc <= ch2_acc + {8'b0, ch2_s3};
            result_2 <= ch2_acc[15:8] ^ ch2_s3;
        end
    end

    // Channel 3
    reg [7:0] ch3_s1, ch3_s2, ch3_s3;
    reg [15:0] ch3_acc;
    always @(posedge clk) begin
        if (rst) begin
            ch3_s1 <= 0; ch3_s2 <= 0; ch3_s3 <= 0; ch3_acc <= 0; result_3 <= 0;
        end else begin
            ch3_s1 <= ch3_acc[7:0] ^ 8'hFF;
            ch3_s2 <= ch3_s1 + ch3_s1[7:4];
            ch3_s3 <= ch3_s2 * ch3_s2[2:0];
            ch3_acc <= ch3_acc + {8'b0, ch3_s3};
            result_3 <= ch3_acc[15:8] ^ ch3_s3;
        end
    end

    // Channel 4
    reg [7:0] ch4_s1, ch4_s2, ch4_s3;
    reg [15:0] ch4_acc;
    always @(posedge clk) begin
        if (rst) begin
            ch4_s1 <= 0; ch4_s2 <= 0; ch4_s3 <= 0; ch4_acc <= 0; result_4 <= 0;
        end else begin
            ch4_s1 <= ch4_acc[7:0] ^ 8'h69;
            ch4_s2 <= ch4_s1 + ch4_s1[6:3];
            ch4_s3 <= ch4_s2 * ch4_s2[1:0];
            ch4_acc <= ch4_acc + {8'b0, ch4_s3};
            result_4 <= ch4_acc[15:8] ^ ch4_s3;
        end
    end

    // Channel 5
    reg [7:0] ch5_s1, ch5_s2, ch5_s3;
    reg [15:0] ch5_acc;
    always @(posedge clk) begin
        if (rst) begin
            ch5_s1 <= 0; ch5_s2 <= 0; ch5_s3 <= 0; ch5_acc <= 0; result_5 <= 0;
        end else begin
            ch5_s1 <= ch5_acc[7:0] ^ 8'hB7;
            ch5_s2 <= ch5_s1 - ch5_s1[4:1];
            ch5_s3 <= ch5_s2 * ch5_s2[3:0];
            ch5_acc <= ch5_acc + {8'b0, ch5_s3};
            result_5 <= ch5_acc[15:8] ^ ch5_s3;
        end
    end

    // Channel 6
    reg [7:0] ch6_s1, ch6_s2, ch6_s3;
    reg [15:0] ch6_acc;
    always @(posedge clk) begin
        if (rst) begin
            ch6_s1 <= 0; ch6_s2 <= 0; ch6_s3 <= 0; ch6_acc <= 0; result_6 <= 0;
        end else begin
            ch6_s1 <= ch6_acc[7:0] ^ 8'hD2;
            ch6_s2 <= ch6_s1 + ch6_s1[5:0];
            ch6_s3 <= ch6_s2 * ch6_s2[7:4];
            ch6_acc <= ch6_acc + {8'b0, ch6_s3};
            result_6 <= ch6_acc[15:8] ^ ch6_s3;
        end
    end

    // Channel 7
    reg [7:0] ch7_s1, ch7_s2, ch7_s3;
    reg [15:0] ch7_acc;
    always @(posedge clk) begin
        if (rst) begin
            ch7_s1 <= 0; ch7_s2 <= 0; ch7_s3 <= 0; ch7_acc <= 0; result_7 <= 0;
        end else begin
            ch7_s1 <= ch7_acc[7:0] ^ 8'h4E;
            ch7_s2 <= ch7_s1 - ch7_s1[7:5];
            ch7_s3 <= ch7_s2 * ch7_s2[3:0];
            ch7_acc <= ch7_acc + {8'b0, ch7_s3};
            result_7 <= ch7_acc[15:8] ^ ch7_s3;
        end
    end

endmodule
