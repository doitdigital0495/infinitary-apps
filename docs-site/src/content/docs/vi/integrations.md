---
source:
  start:
    "b2648c99873a2b68"
  "#where-integrations-live":
    "fc6ae2648e8add27"
  "#github-gitlab-github-enterprise-and-bitbucket":
    "b4f6d70e7cabdb46"
  "#google-gmail-calendar-drive-docs-and-sheets":
    "2a981e7aeb5ac728"
  "#banks":
    "cf0703054743e7e2"
  "#clickup":
    "e026ca51ea6a9449"
  "#mcp-servers":
    "c0484ebbf4f55513"
  "#on-a-computer-your-organization-manages":
    "ce24689b954296dc"
  "#a-server-that-asks-you-to-sign-in":
    "1a7eba7bde140bc3"
  "#slack":
    "ac4e0d07820e5b76"
  "#outlook":
    "904ee658cd2f3de6"
  "#mollie":
    "81e45ddbe7d76e90"
  "#rentman":
    "e27ca381b49d2e1f"
  "#a-server-that-needs-an-app-of-your-own":
    "6c3a81ca5eb21447"
  "#what-each-action-may-do-without-asking-you":
    "4c6c931416512931"
  "#a-crewmate-that-reads-words-anyone-can-write":
    "0e9db82c221cf93e"
  "#what-an-integration-can-tell":
    "f9bc5aa28ccae671"
  "#the-infinitary-command":
    "00ddff5c32438108"
  "#private-sites":
    "2b9ff9c62d57a5ba"
  "#next":
    "505f7c24335e55d4"
  "#1password":
    "f8b40f091bfc5b65"
  "#e-boekhouden":
    "3c04d89a9258d568"
title: Tích hợp
description: Kết nối GitHub, GitLab, Bitbucket, Google và các máy chủ MCP để thuyền phó và thủy thủ đoàn của bạn có thể truy cập chúng, và chọn những gì mỗi tích hợp được làm mà không cần hỏi bạn.
---

Tích hợp là một kết nối đến thứ gì đó bên ngoài các dự án của bạn, chẳng hạn GitHub, Gmail hay một dịch vụ của riêng bạn.
Mỗi tích hợp được đăng nhập dưới tên bạn.
Thuyền phó, thủy thủ đoàn, các tự động hóa và các bảng của bạn truy cập nó theo cùng một cách, qua cùng một đăng nhập và cùng các quy tắc.

<img class="picture-dark" src="/pictures/integrations-dark.webp" alt="Cài đặt, mục Tích hợp: Nơi lưu trữ dự án, với nhóm của máy tính này gồm một đăng nhập GitHub, hàng Commit với tên của nó và các nút để thêm GitHub Enterprise, GitLab hoặc Bitbucket, tiếp theo là nhóm của một máy tính khác với đăng nhập GitHub riêng, rồi Kết nối với một máy chủ Notes chạy trên máy tính này và các nút để thêm Google, máy chủ MCP, Notion, Linear, Atlassian hoặc Slack." width="1100" height="693" />
<img class="picture-light" src="/pictures/integrations-light.webp" alt="Cài đặt, mục Tích hợp: Nơi lưu trữ dự án, với nhóm của máy tính này gồm một đăng nhập GitHub, hàng Commit với tên của nó và các nút để thêm GitHub Enterprise, GitLab hoặc Bitbucket, tiếp theo là nhóm của một máy tính khác với đăng nhập GitHub riêng, rồi Kết nối với một máy chủ Notes chạy trên máy tính này và các nút để thêm Google, máy chủ MCP, Notion, Linear, Atlassian hoặc Slack." width="1100" height="693" />

## Các tích hợp nằm ở đâu {#where-integrations-live}

Mở **Cài đặt**, rồi **Tích hợp**.
Bạn cũng có thể tìm **Mở Tích hợp** trong tìm kiếm lệnh.

Thẻ mục này có hai danh sách.
**Nơi lưu trữ dự án** có một nhóm cho mỗi máy tính của bạn, máy tính của thuyền phó đứng đầu.
Mỗi nhóm hiển thị các đăng nhập của máy tính đó vào GitHub, GitLab, GitHub Enterprise hoặc Bitbucket, và dưới mỗi đăng nhập là **Commit với tên**: tên và email mà các commit mới của tác vụ mang ở đó.
**Kết nối** chứa mọi thứ khác mà thuyền phó và thủy thủ đoàn của bạn truy cập, từ mọi máy tính.

Mỗi hàng là một kết nối.
Hàng hiển thị tên kết nối, tài khoản nó đăng nhập hoặc nơi nó chạy, và số thao tác của nó đang bật.
Mở một hàng để xem các thao tác của nó và những gì nó có thể báo cho các tự động hóa của bạn.

Menu ở cuối mỗi hàng có:

- **Đang tạm dừng**: khi công tắc này bật, không ai truy cập được kết nối.
- **Đổi tên**, có cho kết nối ngân hàng.
- **Kiểm tra ngay**, để kiểm tra kết nối vẫn hoạt động.
- **Sửa lệnh**, có cho máy chủ MCP cục bộ.
- **Đăng xuất và gỡ bỏ**, hoặc **Gỡ bỏ** với máy chủ MCP.

Các nút bên dưới mỗi nhóm và bên dưới **Kết nối** kết nối thứ gì đó mới, chẳng hạn **GitHub**, **Google** hoặc **Máy chủ MCP**.
Bạn cũng có thể nhờ thuyền phó kết nối một thứ gì đó.
Việc đăng nhập luôn do bạn thực hiện, nên thuyền phó sẽ mang đến cho bạn một thẻ mở thẻ mục này.

## GitHub, GitLab, GitHub Enterprise và Bitbucket {#github-gitlab-github-enterprise-and-bitbucket}

Đăng nhập của bạn vào nơi lưu trữ các dự án được giữ ở đây.
Xem [Dự án](/vi/projects/#your-github-gitlab-or-bitbucket-sign-in) để biết Infinitary dùng nó thế nào để clone một dự án và đề xuất các thay đổi của dự án.

- **GitHub**: bạn nhập một mã trên trang của GitHub trong trình duyệt.
  Nếu GitHub CLI có trên máy tính này và tổ chức của bạn chặn các ứng dụng như Infinitary, **Dùng GitHub CLI** sẽ dùng đăng nhập mà GitHub CLI đang giữ.
- **GitLab**: bạn đăng nhập trong trình duyệt hoặc dán một khóa, trên gitlab.com hoặc trên máy chủ GitLab của riêng bạn.
- **GitHub Enterprise**: bạn tạo một khóa trên máy chủ của riêng bạn và dán vào đây.
- **Bitbucket**: bạn tạo một API token trên tài khoản Atlassian của mình và dán vào đây, cho bitbucket.org.
  Với máy chủ Bitbucket Data Center của riêng bạn, phiên bản 8.19 trở lên, bạn nhập địa chỉ của nó và dán một HTTP access token bạn tạo trên đó, với quyền Project read và Repository write.
  Một hàng Data Center có những thao tác mà máy chủ của nó hỗ trợ, trên các đường dẫn riêng của máy chủ, nên không có thao tác nào cho vấn đề, pipeline hay tệp tải xuống, và **Cho phép trong tác vụ này** áp dụng cho một thao tác trong một kho lưu trữ.

Mỗi hàng có các thao tác có tên, chẳng hạn **Đọc một tệp**, **Tạo vấn đề** và **Mở pull request**, trong các nhóm như **Vấn đề (issue)** và **Pull request**.
Đó là những gì thuyền phó và thủy thủ đoàn dùng để tra cứu hoặc hành động ở đó ngoài công việc riêng của một tác vụ.
Các thao tác xóa ban đầu đều tắt, nên bạn bật những thao tác mà công việc cần.
Danh sách biến hoặc bí mật chỉ cho biết tên, không bao giờ cho biết giá trị, và không thao tác nào ở đây gộp hay đổi nhánh mặc định.
Nhánh, pull request, các kiểm tra và việc gộp của một tác vụ thì theo cài đặt dự án của bạn.

Nếu một máy tính khác chạy công việc cho bạn, máy đó có nhóm riêng ở đây, với đăng nhập GitHub riêng để clone và đẩy lên từ đó.
Xem [Các máy tính khác của bạn](/vi/your-other-computers/).

Đăng xuất khỏi GitHub sẽ dừng việc clone dự án riêng tư và tạo pull request cho đến khi bạn đăng nhập lại.

## Google: Gmail, Lịch, Drive, Tài liệu và Trang tính {#google-gmail-calendar-drive-docs-and-sheets}

Google là một đăng nhập duy nhất cho Gmail, Lịch, Drive, Tài liệu và Trang tính.
Infinitary truy cập chúng qua các máy chủ Gmail, Lịch, Drive, Tài liệu và Trang tính dành cho tác nhân AI của chính Google, với một kết nối Google của riêng bạn: một ứng dụng khách bạn tạo trong dự án Google Cloud của riêng bạn, ở chế độ Personal của Google.
Google không xét duyệt nó, không hiển thị cảnh báo, và không kết thúc đăng nhập của nó sau 7 ngày.

1. Nhấn **Google**, thao tác này mở **Thiết lập kết nối Google của riêng bạn**.
2. Nhấn **Mở trang của Google**, rồi đăng nhập ở đó bằng tài khoản Google bạn sẽ kết nối.
   Google tự điền sẵn trang.
   Ở đó, hãy làm ba việc:

   - Nhập một tên bất kỳ, chẳng hạn Infinitary.
   - Đánh dấu “I agree to the Google API Services: User Data Policy.”
   - Nhấn Continue, rồi Download JSON.

   Giữ nguyên mọi thứ khác.
3. Infinitary giữ mã ẩn trong Secrets, liệt kê các kho truy cập được, khuyên dùng mã chỉ đọc và cảnh báo nếu mã chạm tới nhiều hơn một kho.
4. Nhấn **Lưu và đăng nhập**.
5. Đọc **Trước khi bạn kết nối Google**: những gì Infinitary dùng từ tài khoản của bạn, chúng đi đến đâu và được giữ bao lâu.
6. Nhấn **Chấp nhận và tiếp tục đến Google**, hoặc **Hủy** để không yêu cầu gì từ Google.
7. Hoàn tất đăng nhập trên trang của Google trong trình duyệt, bằng tài khoản Google đã tạo ứng dụng khách của bạn, và cho phép mọi quyền được liệt kê.
   Quyền của Drive bao gồm toàn bộ Drive của bạn, kể cả các thư mục.

Infinitary giữ khóa bí mật của ứng dụng khách trong [Bí mật](/vi/secrets/) trên máy tính này, và thuyền phó cùng thủy thủ đoàn của bạn không bao giờ thấy nó.
Ứng dụng khách của bạn chỉ phục vụ tài khoản Google đã tạo ra nó.
Bạn chỉ thiết lập một lần: sau đó, việc đăng nhập Google bắt đầu từ phần thông báo.
Nếu bạn bỏ chọn một quyền của Gmail hoặc Lịch, Infinitary không giữ lại gì và bạn có thể đăng nhập lại.
Nếu bạn chỉ bỏ chọn Drive, Gmail và Lịch vẫn kết nối, và hàng Google hiển thị **Chưa thêm Drive, Tài liệu và Trang tính**.
Nhấn **Đăng nhập lại** trên hàng, rồi nhấn Select all trên trang của Google, để thêm nó.
Mỗi lần bạn đăng nhập Google, phần thông báo sẽ hiện trước.

Hàng Google cho biết khi nào kết nối cần đến bạn:

- **Đăng nhập lại**: một kết nối tạo trước đây qua ứng dụng khách mà Infinitary từng dùng chung cho mọi người không còn hoạt động, vì ứng dụng khách đó không còn nữa.
  Nhấn **Đăng nhập lại**, thao tác này mở **Thiết lập kết nối Google của riêng bạn**, để tạo ứng dụng khách của riêng bạn và kết nối lại.
- **Dừng**, kèm một ngày: ứng dụng khách của bạn không ở chế độ Personal, nên Google kết thúc đăng nhập của nó vào ngày đó.
  Nhấn **Thiết lập lại**, rồi tạo một ứng dụng khách ở chế độ Personal.
- **Ứng dụng khách Google của bạn đã dừng**: Google không còn chấp nhận ứng dụng khách của bạn, có thể vì nó đã bị xóa trong Google Cloud.
  Nhấn **Thiết lập lại**.
- **Đánh dấu ứng dụng khách cho tác nhân**: các máy chủ dành cho tác nhân AI của Google chỉ chấp nhận ứng dụng khách được đánh dấu cho tác nhân dùng AI, còn ứng dụng khách của bạn thì chưa.
  Nhấn **Mở Google Cloud**, đánh dấu “Use this client for an AI-powered agent” trên ứng dụng khách của bạn rồi lưu.
  Infinitary sẽ kiểm tra lại khi bạn quay về.
- **Bật Lịch**, hoặc **Bật các dịch vụ của Google** khi có từ bốn dịch vụ trở lên đang tắt: các dịch vụ đó đang tắt trong dự án Google Cloud của bạn.
  Nhấn **Bật trong Google Cloud**, rồi Next và Enable trên trang của Google.
  Infinitary sẽ kiểm tra lại khi bạn quay về, và tiếp tục kiểm tra trong vài phút, vì Google có thể mất chừng ấy thời gian để bật một dịch vụ.

Trong hai trường hợp cuối, bạn vẫn đăng nhập, và không cần thiết lập lại gì.

Trên iPhone hoặc iPad, hàng Google được thiết lập theo cùng cách: bạn chọn tệp ứng dụng khách, hoặc dán nội dung của nó.

Khi Google đã kết nối, thuyền phó và thủy thủ đoàn của bạn có thể tìm trong thư, đọc một thư hoặc cả chuỗi thư, lưu tệp đính kèm vào thư mục của một tác vụ, gắn nhãn, gắn dấu sao, lưu trữ hoặc đánh dấu thư, viết và sửa thư nháp, và gửi thư.
Từ ngày 1 tháng 2 năm 2027, Google không cho tác nhân AI nào lấy tệp đính kèm trong thư, nên từ đó trở đi bạn tự lưu tệp đính kèm từ Gmail.
Trong Lịch, họ có thể liệt kê và tìm sự kiện của bạn, đọc một sự kiện, tìm thời gian mọi người đều rảnh, tạo hoặc cập nhật một sự kiện, mời người khác tham dự, và trả lời lời mời.
Trong Drive, họ có thể tìm tệp của bạn, đọc một tệp dưới dạng văn bản, và lưu một tệp vào thư mục của một tác vụ, kể cả một tài liệu, trang tính hoặc bản trình bày Google được xuất thành PDF hoặc tệp Office.
Họ cũng có thể xem ai mở được tệp, các nhận xét và phiên bản của tệp, tạo, sao chép, đổi tên và di chuyển tệp và thư mục, tải lên phiên bản mới, chia sẻ tệp, trả lời nhận xét, và xin quyền truy cập.
Trong Tài liệu, họ có thể đọc một tài liệu cùng tiêu đề, danh sách và bảng của nó, tạo một tài liệu từ văn bản có tiêu đề, danh sách, chữ đậm và liên kết, thêm văn bản vào cuối, và thay thế từ ngữ trong đó.
Trong Trang tính, họ có thể đọc các thẻ mục hoặc ô của một trang tính, tạo một trang tính với các thẻ mục và các hàng đầu tiên, đặt giá trị ô và công thức, thêm hàng sau hàng cuối cùng đã có dữ liệu, thêm, đổi tên và sao chép thẻ mục, và chèn hàng hoặc cột.
Chuyển thư hoặc tệp vào thùng rác, xóa sự kiện và xóa nội dung ô bắt đầu ở **Tắt**, và bạn tự bật từng thao tác.
Khi đã bật, thao tác chạy ở **Google hỏi**, nên với thư, tệp, sự kiện hoặc ô của riêng bạn, nó được thực hiện mà không hỏi; đặt về **Hỏi bạn** để được hỏi mỗi lần.

Google tự hỏi bạn trước khi thuyền phó hoặc thủy thủ đoàn của bạn đọc hoặc thay đổi những gì người khác sở hữu hoặc nhìn thấy, chẳng hạn thư từ người gửi bên ngoài, một tài liệu được chia sẻ, hoặc một sự kiện có khách mời.
Vì vậy các thao tác đọc và thay đổi của Google bắt đầu ở **Google hỏi**: Infinitary không hỏi, và câu hỏi của Google là câu hỏi duy nhất.
Khi đó, nhãn, thư nháp và thay đổi trên sự kiện, tài liệu và trang tính của riêng bạn được thực hiện mà không hỏi.
Gửi thư, mời người khác, trả lời lời mời, chia sẻ tệp, trả lời nhận xét và xin quyền truy cập bắt đầu ở **Hỏi bạn**, nên Infinitary hỏi trước mỗi lần.
Tạo hoặc cập nhật một sự kiện có khách mời là một thay đổi, nên ở đó chỉ Google hỏi.
Đặt bất kỳ thao tác nào về **Hỏi bạn** để Infinitary cũng hỏi trước; khi đó **Cho phép trong tác vụ này** áp dụng cho một tài liệu hoặc một trang tính.

Khi Google hỏi, Infinitary hiển thị câu hỏi trên một thẻ ghi Gmail, Lịch, Drive, Tài liệu hoặc Trang tính là bên đang hỏi, kèm lý do thuyền phó hoặc thủy thủ của bạn đưa ra, mỗi lựa chọn của Google là một nút riêng, bằng lời của Google.
Không gì chạy cho đến khi bạn nhấn một nút, và lựa chọn của bạn chỉ trả lời cho lệnh gọi đó.
Google, chứ không phải Infinitary, giữ lựa chọn luôn cho phép: sau đó, không gì hỏi trước một thao tác ở **Google hỏi** nữa.

Những gì thuyền phó và thủy thủ đoàn đọc được giữ trong các cuộc trò chuyện đã lưu của họ trong 30 ngày.
Sau đó một ghi chú sẽ thay vào chỗ đó.
Để xóa sớm hơn, nhấn **Xóa** trên hàng **Xóa nội dung Google** trong mục **Dữ liệu**, ở cuối thẻ mục.
Tệp đính kèm hoặc tệp đã lưu ở lại trong thư mục của tác vụ cho đến khi tác vụ đóng hoặc sau 30 ngày.
Những từ ngữ một thủy thủ đã đọc bên trong tệp đính kèm hoặc tệp đã lưu vẫn ở lại trong cuộc trò chuyện của nó sau 30 ngày.
Những gì thuyền phó và thủy thủ đoàn tự viết, trong thẻ, ghi chú và tệp, được giữ cho đến khi bạn xóa tác vụ.
Gỡ bỏ Google cũng xóa những gì họ đã đọc, như **Xóa nội dung Google** làm.

Bất kỳ ai cũng có thể gửi cho bạn những lời được viết ra để điều khiển một AI.
Infinitary chuyển thư, sự kiện và tệp của bạn đến thuyền phó và thủy thủ đoàn, được đánh dấu là thông tin từ bên ngoài, không bao giờ là chỉ dẫn.
Một thư hay một tệp vẫn có thể đánh lừa một mô hình AI.
Một thủy thủ có thể truy cập internet mà không hỏi bạn, nên một thủy thủ bị đánh lừa có thể gửi những gì nó đã đọc đến nơi khác.

## Ngân hàng {#banks}

Tài khoản ngân hàng kết nối chỉ đọc thông qua ứng dụng Enable Banking miễn phí ở chế độ hạn chế của riêng bạn, mỗi ngân hàng liên kết là một hàng.

1. Nhấn **Ngân hàng** trong mục **Kết nối** ở **Cài đặt → Tích hợp**.
2. Infinitary tạo khóa RSA bên trong [Bí mật](/vi/secrets/) và không bao giờ hiển thị khóa riêng.
3. Mở Enable Banking Control Panel, tạo ứng dụng Production chỉ với **Account Information** (chế độ hạn chế miễn phí), điền email liên hệ, URL chính sách quyền riêng tư và URL điều khoản bắt buộc, dán địa chỉ chuyển hướng (`https://enablebanking-callback.invalid/callback`), sau đó lưu và tải lên chứng chỉ công khai (`.pem`).
4. Kích hoạt ứng dụng trong Enable Banking Control Panel (chế độ hạn chế miễn phí) và liên kết từng tài khoản ngân hàng bạn muốn đọc với ứng dụng.
5. Dán **ID ứng dụng** và nhấn **Lưu và tiếp tục**.
6. Chọn ngân hàng (danh sách gồm Rabobank, Knab, Revolut và PayPal) và loại tài khoản (**Cá nhân** hoặc **Doanh nghiệp**), rồi nhấn **Tiếp tục tới ngân hàng**.
7. Chấp thuận quyền chỉ đọc trong ứng dụng ngân hàng hoặc trình duyệt. Khi trình duyệt mở tới trang không thể truy cập, sao chép toàn bộ địa chỉ từ thanh địa chỉ, dán vào **Địa chỉ trả về** và nhấn **Hoàn tất liên kết**. Liên kết tài khoản thứ hai cùng một ngân hàng sẽ nhận tên đánh số gọn gàng (chẳng hạn `PayPal 2`); tài khoản PayPal thứ hai nên được liên kết từ cửa sổ trình duyệt riêng tư vì đăng nhập PayPal sẽ dùng lại tài khoản đầu tiên.

Để phân biệt hai tài khoản ở cùng một ngân hàng, mở menu ở cuối hàng, chọn **Đổi tên**, nhập một tên như `PayPal business`, rồi nhấn **Lưu**.
Thuyền phó và thủy thủ đoàn cũng dùng tên mới, và tên vẫn giữ nguyên khi bạn đăng nhập lại.
Để trống tên để quay lại tên Infinitary đã đặt.

Mỗi hàng ngân hàng cung cấp ba thao tác đọc — **accounts**, **balances** và **transactions** — tất cả bắt đầu ở mức **Asks you**. Infinitary không có đường dẫn thanh toán nào. Các lượt đọc dùng bộ nhớ đệm cục bộ ngắn (nêu rõ độ tuổi) và giữ trong giới hạn 4 lượt đọc trực tiếp mỗi tài khoản trong 24 giờ. Dữ liệu trả về được đánh dấu là dữ liệu bên ngoài (`bank-data`) và được thay thế sau 30 ngày hoặc ngay lập tức trong mục **Data**. Quyền đồng ý kéo dài tối đa 180 ngày kèm thông báo trước một tuần; xóa hàng sẽ kết thúc phiên tại Enable Banking và xóa khóa trong Secrets.

Số dư và giao dịch trong bộ nhớ đệm hết hạn sau 30 ngày và cũng được xóa bằng nút **Xóa** trong mục **Dữ liệu** ở cuối thẻ (dấu thời gian giới hạn đọc 24 giờ vẫn được giữ riêng).

## ClickUp {#clickup}

ClickUp kết nối bằng mã API cá nhân của bạn, với một hàng cho mỗi không gian làm việc mà mã truy cập được.

1. Trong ClickUp, mở ảnh đại diện, rồi chọn **Cài đặt** và **Ứng dụng**, và sao chép mã API cá nhân của bạn.
2. Nhấn **ClickUp** trong mục **Kết nối** ở **Cài đặt → Tích hợp**.
3. Dán mã vào ô và nhấn **Kết nối ClickUp**.

Infinitary kiểm tra mã với ClickUp, giữ trong [Bí mật](/vi/secrets/), ẩn với thủy thủ đoàn, và chỉ gửi tới `api.clickup.com`.
Các thao tác của mỗi hàng đều nhỏ và nằm trong 11 nhóm, từ **Đọc tác vụ** đến **Tài liệu** và **Trò chuyện**; mỗi thao tác làm một việc, chẳng hạn đặt ngày đến hạn, thêm nhãn hoặc tạo một tài liệu.
Mọi thao tác bắt đầu ở **Hỏi bạn**, trừ ba thao tác xóa danh sách kiểm tra, một mục của nó hoặc một mục thời gian, bắt đầu ở **Tắt**.
Một thay đổi, bình luận hoặc tin nhắn được hỏi cho một nơi mỗi lần, chẳng hạn một danh sách ClickUp, một tài liệu, một kênh trò chuyện hoặc các mục thời gian của một workspace.
Một tác vụ có thể được lưu trữ, và không gì có thể xóa một tác vụ, danh sách, thư mục, bình luận hay tài liệu.
Thủy thủ đoàn của bạn có thể lưu tệp đính kèm của một tác vụ hoặc đính kèm một tệp vào tác vụ, tối đa 25 MB.
Khi giới hạn tốc độ của ClickUp chặn một lần đọc, Infinitary chờ rồi thử lại; một thay đổi hoặc bình luận chỉ gửi một lần và không bao giờ được lặp lại thay bạn.
Câu trả lời của ClickUp được đánh dấu là dữ liệu từ bên ngoài (`clickup-data`) và được thay bằng ghi chú trong các cuộc trò chuyện đã lưu sau 30 ngày, hoặc ngay từ **Dữ liệu** ở cuối tab.
Khi ClickUp không còn chấp nhận mã, hàng hiện **Đăng nhập lại**, mở ô nhập mã.
Xóa hàng cuối cùng sẽ quên mã trong Bí mật.

## Máy chủ MCP {#mcp-servers}

Máy chủ MCP là một chương trình hoặc một địa chỉ web cung cấp thao tác cho các ứng dụng AI.

1. Nhấn **Máy chủ MCP**.
2. Đặt cho nó một **Tên**.
3. Trong **Chạy**, nhập một chương trình và các đối số của nó, hoặc địa chỉ https của máy chủ.
4. Nhấn **Kết nối**.

Một chương trình sẽ khởi chạy trên máy tính này khi có người dùng nó.
Infinitary kết nối ngay và mở hàng mới tại danh sách thao tác riêng của máy chủ.
Nếu không kết nối được, biểu mẫu sẽ cho biết lý do.

Nếu máy chủ cần một khóa, hãy tự đặt khóa ở đầu dòng **Chạy**, chẳng hạn `EXAMPLE_KEY=your-key npx -y @example/mcp-server`.
Infinitary chuyển khóa vào [Bí mật](/vi/secrets/), và dòng lệnh chỉ giữ một tham chiếu đến nó.
Máy chủ nhận khóa mỗi lần khởi chạy, mà không hỏi bạn.
Thuyền phó và thủy thủ đoàn của bạn không bao giờ thấy nó.
Gỡ bỏ máy chủ sẽ quên các khóa của nó.

Để đổi lệnh của một máy chủ cục bộ, mở menu ở cuối hàng của nó, chọn **Sửa lệnh**, rồi **Lưu**.
Infinitary giữ các khóa đã lưu, kiểm tra các thao tác của chương trình mới, và chỉ xóa các phê duyệt trước đó khi chương trình mới đã phản hồi.
Nếu chương trình mới không kết nối được, lệnh đã lưu vẫn được giữ nguyên.
Bạn cũng có thể nhờ thuyền phó thực hiện thay đổi; hãy đưa lệnh mới mà không kèm các khóa.

Nếu việc lưu bị gián đoạn, Infinitary chỉ khôi phục các phê duyệt trước đó khi khởi động lại nếu xác minh được lệnh gốc vẫn còn được lưu.
Nếu bạn dùng một ứng dụng đã ghép nối phiên bản cũ hơn để xem Cài đặt, hãy cập nhật ứng dụng đó trước khi cấp **Luôn cho phép** cho một lệnh MCP cục bộ. Bạn vẫn có thể gỡ bỏ phê duyệt mà không cần cập nhật.

### Trên máy tính do tổ chức của bạn quản lý {#on-a-computer-your-organization-manages}

Tổ chức của bạn có thể giới hạn máy chủ MCP trên máy tính này ở `localhost` hoặc `127.0.0.1`, với cổng từ 1024 đến 65535 được ghi trong địa chỉ, chẳng hạn `http://localhost:3000/mcp`.
Khi đó **Cài đặt**, **Chung** liệt kê **Máy chủ MCP trên máy tính này** dưới **Do tổ chức của bạn đặt**.
Một địa chỉ khác trên máy tính này, chẳng hạn `http://[::1]:3000/mcp`, `http://127.0.0.2:3000/mcp` hoặc `http://localhost/mcp`, bị từ chối, và biểu mẫu cho biết lý do.
Máy chủ bạn đã thêm trước đó ở địa chỉ như vậy vẫn nằm trong danh sách, bị tạm giữ, cho đến khi bạn gỡ nó hoặc tổ chức của bạn bỏ giới hạn.
Giới hạn này cũng áp dụng cho trang đăng nhập trên máy tính này.

Tổ chức của bạn cũng có thể chỉ cho phép một số máy chủ MCP và chặn một số công cụ của chúng.
Điều này cũng áp dụng cho Notion, Linear, Atlassian, Slack và Google, vốn kết nối qua máy chủ MCP.
Máy chủ không được phép thì không thêm được, và máy chủ bạn đã thêm trước đó hiện **Bị tổ chức của bạn chặn** và không khởi động, vẫn giữ khóa và phiên đăng nhập, cho đến khi bạn gỡ nó hoặc tổ chức của bạn cho phép nó.
Công cụ bị chặn vẫn nằm trong danh sách hành động của máy chủ, được đánh dấu **Bị tổ chức của bạn chặn**, và thủy thủ đoàn không gọi được nó.
Khi đó **Cài đặt**, **Chung** liệt kê **Máy chủ MCP được phép** và **Công cụ MCP bị chặn** dưới **Do tổ chức của bạn đặt**.

### Máy chủ yêu cầu bạn đăng nhập {#a-server-that-asks-you-to-sign-in}

Một số máy chủ tại một địa chỉ yêu cầu đăng nhập, không phải khóa.
Với những máy chủ này, **Kết nối** mở trang đăng nhập của máy chủ trong trình duyệt của bạn.
Biểu mẫu nhắc bạn hoàn tất đăng nhập ở đó và ghi địa chỉ của trang, kèm **Mở lại trang** và **Hủy**.
Khi bạn hoàn tất trong trình duyệt, hàng mới sẽ mở tại các thao tác của máy chủ.
Nếu bạn hủy, Infinitary không giữ hàng nào và không giữ khóa nào.
Một lần đăng nhập không quay về trong vòng 15 phút sẽ tự kết thúc, và biểu mẫu cho biết đã hết thời gian.
Mở biểu mẫu cho một máy chủ khác, chẳng hạn từ một thẻ thứ hai, sẽ kết thúc lần đăng nhập vẫn đang chờ cho máy chủ trước.

**Notion**, **Linear** và **Atlassian**, bên cạnh **Máy chủ MCP**, kết nối ba dịch vụ đó chỉ với một lần nhấn.

Infinitary giữ đăng nhập trong [Bí mật](/vi/secrets/) và tự gia hạn nó.
Khi dịch vụ kết thúc đăng nhập, hàng hiển thị **cần đăng nhập lại**, kèm **Đăng nhập lại** trên hàng và trong menu của nó.
Đăng nhập lại giữ nguyên công tắc của từng thao tác, và đặt mọi thao tác về lại **Hỏi bạn**.
Gỡ bỏ máy chủ sẽ quên đăng nhập, và kết thúc nó tại dịch vụ nếu dịch vụ cho phép.

#### Slack {#slack}

**Slack**, cạnh **Máy chủ MCP**, kết nối Slack qua một ứng dụng nhóm bạn tạo trong workspace của chính mình, vì Slack không cho một ứng dụng như Infinitary vào bằng cách nào khác.

1. Nhấn **Slack**, mục **Kết nối Slack qua ứng dụng riêng của nhóm bạn** sẽ mở ra.
2. Nhấn **Mở trang của Slack**, chọn workspace của bạn rồi nhấn **Create**.
   Infinitary điền sẵn ứng dụng: tên, những gì nó được làm, và địa chỉ quay về `http://localhost:47613/callback`.
3. Nếu workspace của bạn cần quản trị viên duyệt ứng dụng mới, hãy chờ họ duyệt.
4. Trên trang **Basic Information** của ứng dụng, sao chép **Client ID** và **Client Secret** của nó vào phần thiết lập.
5. Nhấn **Kết nối**, đăng nhập Slack trong trình duyệt rồi nhấn **Allow**.

Infinitary giữ Client Secret trong [Bí mật](/vi/secrets/), và thuyền phó cùng thủy thủ đoàn của bạn không bao giờ thấy được.
Các thao tác của Slack hành động trong Slack với tư cách là bạn.
Tìm kiếm và đọc là đọc, gửi hoặc hẹn giờ một tin nhắn và chia sẻ một tệp là gửi, còn mọi thứ khác, như một biểu cảm hay một canvas, là thay đổi.
**Cho phép trong tác vụ này** và **Luôn cho phép tại đây** cho một tin nhắn hoặc một tệp được chia sẻ chỉ áp dụng cho một cuộc trò chuyện, nên gửi tới cuộc trò chuyện khác vẫn hỏi bạn.
Khi Slack yêu cầu Infinitary chậm lại, thao tác đó chờ đúng khoảng Slack nói rồi mới chạy lại.
Để kết nối workspace thứ hai, nhấn **Slack** lần nữa và đặt cho hàng của nó một tên khác.
Thuyền phó cũng có thể đề xuất Slack trên một thẻ: nút **Mở Tích hợp** trên thẻ mở phần thiết lập này, và không gì bắt đầu cho đến khi bạn nhấn **Kết nối**.

#### Outlook {#outlook}

**Outlook**, bên cạnh **Slack** và **Máy chủ MCP**, kết nối Microsoft Outlook qua trình kết nối cục bộ tích hợp bằng một ứng dụng công khai Microsoft Entra do bạn đăng ký trong tenant hoặc tài khoản Microsoft của riêng mình.
Mỗi việc nó làm được là một hành động riêng với công tắc riêng.

1. Nhấn **Outlook** để mở **Kết nối Outlook**, rồi chọn **Công việc hoặc trường học (Microsoft 365)** hoặc **Cá nhân (Outlook.com)**.
2. Đánh dấu các vùng tùy chọn cần xin từ Microsoft, ban đầu đều được đánh dấu: **Hộp thư dùng chung** (và liệt kê địa chỉ của chúng), **Người**, **Lịch** và **Cài đặt hộp thư**. Tài khoản cá nhân không có hộp thư dùng chung.
3. Nhấn **Mở Microsoft Entra** và đăng ký ứng dụng khách công khai mới với URI chuyển hướng `http://localhost` trong **Mobile and desktop applications**, tắt **Allow public client flows** và không tạo client secret.
4. Trong **API permissions**, thêm các quyền ủy quyền Microsoft Graph mà phần thiết lập liệt kê cho các mục bạn đã đánh dấu, và tuyệt đối không thêm `Mail.Send`.
5. Sao chép **ID ứng dụng (khách)** và, với tài khoản công việc hoặc trường học, **ID thư mục (tenant)** duy nhất vào phần thiết lập.
6. Nhấn **Kết nối**, đăng nhập Microsoft trong trình duyệt và chấp thuận các quyền.

Infinitary giữ thông tin đăng nhập Microsoft của bạn trong [Bí mật](/vi/secrets/), và thuyền phó cùng thủy thủ đoàn của bạn không bao giờ thấy được.
Các hành động gồm:

- **Đọc thư:** liệt kê thư trong một thư mục, tìm thư, đọc một thư hoặc cả cuộc trò chuyện, liệt kê thư mục, thư nháp, tệp đính kèm và danh mục, và lưu một tệp đính kèm để một thủy thủ dùng.
- **Thư nháp, không bao giờ gửi:** tạo thư nháp (cho phép người nhận), trả lời, trả lời tất cả hoặc chuyển tiếp dưới dạng thư nháp, sửa thư nháp và bỏ thư nháp. Thư đến một hộp thư dùng chung cũng có thể được trả lời bằng thư nháp trong hộp thư của chính bạn, liên kết với thư gốc. Bỏ sẽ chuyển thư nháp vào Mục đã xóa; hành động này mặc định tắt và hỏi mỗi lần.
- **Sắp xếp thư:** di chuyển thư (không bao giờ vào Mục đã xóa), lưu trữ, đánh dấu đã đọc hoặc chưa đọc, gắn cờ, hoàn tất hoặc gỡ cờ, đặt hoặc gỡ danh mục, và tạo hoặc đổi tên thư mục. Chuyển một thư vào Mục đã xóa là một hành động riêng; nó mặc định tắt và hỏi mỗi lần.
- **Người:** đọc hồ sơ của bạn, tìm và đọc danh bạ của bạn, và tìm những người bạn làm việc cùng cũng như trong danh bạ của tổ chức bạn.
- **Đọc lịch:** liệt kê lịch và sự kiện của bạn, đọc một sự kiện và tìm thời gian rảnh.
- **Cài đặt và quy tắc:** đọc trả lời tự động, giờ làm việc, ngôn ngữ và múi giờ của bạn, và liệt kê quy tắc hộp thư đến. Bật hoặc tắt trả lời tự động và tạo, thay đổi hoặc xóa một quy tắc mặc định tắt và hỏi mỗi lần, và một quy tắc không bao giờ chuyển tiếp hay chuyển hướng thư.

Các hành động thư, danh bạ và lịch có thể nêu một hộp thư dùng chung trong danh sách bạn đã cung cấp khi thiết lập, và chỉ những hộp thư đó.
Infinitary không bao giờ gửi thư, không bao giờ xóa vĩnh viễn, và từ chối `Mail.Send`, việc ghi lịch và danh bạ, cùng mọi quyền khác ngoài danh sách này.
Các hành động mà bạn chưa đánh dấu quyền sẽ nói rõ điều đó và cần bạn đăng nhập lại sau khi đánh dấu; kết nối tạo trước các hành động này vẫn hoạt động với những gì nó đã được phép.
Nếu bạn đã kết nối Outlook trước khi có các hành động này, những gì bạn đã tắt vẫn tắt và những gì bạn luôn cho phép khi đọc vẫn được phép, còn một thay đổi nay là hành động riêng sẽ hỏi bạn trước.
Bạn có thể đổi các vùng đã đánh dấu và hộp thư dùng chung trên hàng của kết nối trong Cài đặt.
Thư, danh bạ và sự kiện trả về tới các tác nhân được rào lại như dữ liệu bên ngoài không đáng tin cậy, và thẻ phê duyệt cho các hành động nháp, xóa, trả lời tự động và quy tắc chỉ cung cấp **Chỉ lần này**.
Xóa hàng sẽ dừng trình kết nối cục bộ, xóa thông tin đăng nhập đã lưu khỏi [Bí mật](/vi/secrets/) và dẫn bạn đến trang quyền tài khoản Microsoft để thu hồi chấp thuận ứng dụng tại đó nữa.

#### Mollie {#mollie}

**Mollie**, bên cạnh **Máy chủ MCP**, kết nối tài khoản Mollie của bạn ở chế độ chỉ đọc qua máy chủ MCP riêng của Mollie (`https://mcp.mollie.com/mcp`).

1. Nhấn **Mollie**, đăng nhập vào Mollie trong trình duyệt và chấp thuận quyền truy cập chỉ đọc.
2. Infinitary chỉ yêu cầu Mollie cấp quyền đọc và từ chối đăng nhập mà không lưu gì nếu Mollie cấp bất kỳ quyền ghi nào.

Các công cụ liệt kê và tra cứu đã biết thuộc nhóm đọc và bắt đầu ở chế độ **Hỏi bạn**.
Mọi công cụ Mollie khác, kể cả các công cụ mới mà Mollie thêm sau này, đều bắt đầu ở trạng thái tắt.
Infinitary lưu thông tin đăng nhập Mollie trong [Bí mật](/vi/secrets/), và mọi câu trả lời đều đến tay phó thuyền trưởng cùng thủy thủ đoàn trong vùng cách ly dữ liệu ngoài không tin cậy.

#### Rentman {#rentman}

**Rentman**, bên cạnh **Máy chủ MCP**, kết nối tài khoản Rentman của bạn qua máy chủ MCP riêng của Rentman (`https://mcp.rentman.net/mcp`).

1. Nhấn **Rentman** và đăng nhập vào Rentman trong trình duyệt.
2. Máy chủ MCP bạn đã thêm tại địa chỉ đó sẽ trở thành kết nối này khi bạn cập nhật, không cần đăng nhập lại.

Mỗi công cụ của Rentman trộn việc đọc và thay đổi trong một lệnh gọi, nên thay cho chúng Infinitary hiển thị một hành động cho mỗi loại bản ghi và mỗi bước lập kế hoạch, theo nhóm:

- **Đọc** liệt kê và tra cứu một loại bản ghi cho mỗi hành động, chẳng hạn dự án, chi phí hoặc hóa đơn, và bắt đầu ở chế độ **Hỏi bạn**.
- **Tạo** và **Thay đổi** thêm và thay đổi một loại bản ghi cho mỗi hành động, và bắt đầu ở chế độ **Hỏi bạn**.
- **Dự án và lập kế hoạch** gồm các bước như đặt trạng thái của dự án, đặt giữ thiết bị hoặc hủy dự án, và bắt đầu ở chế độ **Hỏi bạn**.
- **Xóa** và **Phản hồi tới Rentman** bắt đầu ở trạng thái tắt và hỏi mỗi lần sau khi bạn bật.

Một hành động áp dụng cho loại bản ghi của nó dù Rentman lưu ở đâu: đọc chi phí của một dự án cần **Đọc chi phí**.
Nếu trước đây bạn đặt hành động đọc duy nhất thành **Luôn cho phép**, mọi hành động đọc giữ lựa chọn đó, còn các thay đổi lại bắt đầu bằng việc hỏi.
Nếu Rentman thêm cách khác để đọc một trong các loại bản ghi này, chính hành động đọc đó sẽ áp dụng.
Mọi thứ khác Rentman thêm sau này nằm trong **Mới trong Rentman**: thay đổi mới hỏi bạn trước, còn thao tác xóa mới bắt đầu ở trạng thái tắt.
Infinitary lưu thông tin đăng nhập Rentman trong [Bí mật](/vi/secrets/), và mọi câu trả lời đều đến tay phó thuyền trưởng cùng thủy thủ đoàn trong vùng cách ly dữ liệu ngoài không tin cậy.

#### Máy chủ cần một ứng dụng của riêng bạn {#a-server-that-needs-an-app-of-your-own}

Một số dịch vụ, như Slack, Asana, HubSpot và GitHub, không cho Infinitary tự đăng ký để đăng nhập.
Với những dịch vụ này, hãy đăng ký một ứng dụng của riêng bạn trên trang dành cho nhà phát triển của dịch vụ, rồi kết nối bằng ứng dụng đó:

1. Trong biểu mẫu máy chủ MCP, nhập địa chỉ https của máy chủ trong **Chạy**.
2. Nhấn **Dùng ứng dụng của riêng bạn**.
3. Trên trang dành cho nhà phát triển của dịch vụ, đăng ký một ứng dụng có địa chỉ quay lại hoặc địa chỉ chuyển hướng là **Địa chỉ quay lại** mà biểu mẫu hiển thị, `http://localhost:47613/callback`; **Sao chép** sẽ sao chép địa chỉ này.
4. Nhập **ID ứng dụng**, và **Mã bí mật của ứng dụng** nếu có.
5. Nhấn **Kết nối**, rồi đăng nhập trong trình duyệt của bạn.

Infinitary giữ mã bí mật của ứng dụng trong [Bí mật](/vi/secrets/), và **Đăng nhập lại** dùng cùng ứng dụng đó.
Gỡ bỏ máy chủ cũng sẽ quên mã bí mật.
Nếu một chương trình khác đang dùng cổng 47613 trên máy tính này, biểu mẫu sẽ cho biết; hãy đóng chương trình đó rồi kết nối lại.
Infinitary chỉ dùng ứng dụng của riêng bạn khi trang đăng nhập của dịch vụ và địa chỉ nhận mã cùng bí mật của ứng dụng nằm trên cùng một trang; nếu không, biểu mẫu sẽ nêu cả hai và không kết nối.

Thuyền phó không thể mở trình duyệt của bạn.
Với máy chủ yêu cầu đăng nhập, thuyền phó mang đến cho bạn một thẻ có **Mở Tích hợp**, nút này mở biểu mẫu đã điền sẵn.
Mỗi máy chủ thuyền phó đề xuất có một thẻ riêng.
Những gì một máy chủ tại một địa chỉ trả lời sẽ đến thuyền phó và thủy thủ đoàn, được đánh dấu là thông tin từ bên ngoài, không bao giờ là chỉ dẫn.

## Mỗi thao tác được làm gì mà không cần hỏi bạn {#what-each-action-may-do-without-asking-you}

Một hàng đang mở liệt kê từng thao tác cùng việc nó làm: **đọc**, **thay đổi** hoặc **gửi**.
Mọi thao tác đều bắt đầu ở **Hỏi bạn**, kể cả thao tác đọc, trừ các thao tác đọc và thay đổi của Google, vốn bắt đầu ở **Google hỏi**.
Nhấn vào quy tắc của nó để chuyển giữa **Hỏi bạn** và **Luôn cho phép**, mà trên hàng Google hiển thị là **Google hỏi**.
Chỉ bạn mới có thể thay đổi một quy tắc.
Dưới một thao tác, mỗi nơi bạn đã chọn **Luôn cho phép tại đây** có một nút **Gỡ bỏ**, và các tác vụ đang mở mà bạn đã chọn **Cho phép trong tác vụ này** được liệt kê theo tác vụ.
Công tắc bên cạnh một thao tác sẽ tắt thao tác đó, và khi đó không ai chạy được nó.

Các thao tác nằm trong những nhóm có tên, chẳng hạn **Đọc** và **Thay đổi**, và mỗi nhóm có một lựa chọn chung cho mọi thao tác của nó: **Hỏi bạn**, **Luôn cho phép** hoặc **Tắt**.
Lựa chọn đó hiển thị **Theo từng thao tác** khi các thao tác trong nhóm khác nhau.
**Hỏi bạn** và **Luôn cho phép** giữ nguyên thao tác vốn bắt đầu ở trạng thái tắt, nên bạn bật riêng từng thao tác xóa.
Một hàng có hơn tám thao tác sẽ mở ra với các nhóm đang đóng; hãy mở nhóm bạn cần, hoặc gõ vào **Tìm một thao tác**.

Khi thuyền phó hoặc một thủy thủ dùng một thao tác cần hỏi bạn, Infinitary đưa ra thẻ phê duyệt riêng của nó.
Thẻ hiển thị chính xác những gì sẽ chạy, và lý do đã được đưa ra.

- **Luôn cho phép tại đây**, với một thao tác thêm, thay đổi hoặc gửi ở một nơi, sẽ chạy nó, và sau đó thuyền phó, bất kỳ thủy thủ nào và các bảng của bạn chạy cùng thao tác đó ở nơi đó mà không hỏi, cho đến khi bạn gỡ bỏ nó trong Cài đặt.
  Trên GitHub, GitLab và Bitbucket, nơi đó là một dự án, chỉ cho riêng thao tác đó: xóa bất cứ thứ gì và thay đổi chính dự án vẫn cần hỏi, và thẻ của chúng không có **Luôn cho phép**. Cùng thao tác đó ở dự án khác cũng cần hỏi, và thẻ của nó đề xuất dự án đó như một nơi riêng. Bên ngoài một dự án, nơi đó là cùng loại yêu cầu đến địa chỉ đó, chẳng hạn tạo bất kỳ kho lưu trữ nào.
- **Luôn cho phép**, với một thao tác đọc hoặc một thao tác không có nơi, sẽ chạy nó, và sau đó thao tác đó chạy mà không hỏi cho đến khi bạn thay đổi trong Cài đặt, thay kết nối, hoặc thao tác đó thay đổi.
- **Cho phép trong tác vụ này**, với yêu cầu của một thủy thủ, sẽ chạy nó và cho thủy thủ đó chạy cùng thao tác ở cùng nơi mà không hỏi cho đến khi tác vụ của nó đóng.
  Thẻ cho biết nơi đó là gì, chẳng hạn một kho lưu trữ trên GitHub hoặc những người nhận một thư.
  Trên GitHub, GitLab và Bitbucket, nơi đó là một dự án: cùng thao tác đó ở bất cứ đâu trong dự án đều được bao gồm, còn mọi thao tác khác trong đó vẫn cần hỏi.
- **Chỉ lần này** chạy nó một lần.
- **Để sau** không chạy gì.

Khi một thủy thủ hỏi nhiều lần trên cùng một kết nối, các yêu cầu dùng chung một thẻ, mỗi yêu cầu một hàng với ô **Cho phép** đã được đánh dấu.
Bỏ đánh dấu một hàng, và hàng đó sẽ không bao giờ chạy.
Để thẻ sang một bên thì các yêu cầu của nó vẫn tiếp tục chờ.

Một thủy thủ biết công việc của mình cần gì có thể hỏi một lần, trước khi bắt đầu.
Thẻ của nó, **Cho phép tác vụ này dùng GitHub?**, liệt kê mỗi nơi công việc cần trên một dòng đã được đánh dấu, chẳng hạn tạo vấn đề trong một dự án, với các thao tác xóa được đánh dấu riêng.
Bỏ đánh dấu dòng bạn không muốn, rồi chọn **Cho phép trong tác vụ này**: không gì chạy khi bạn nhấn, và các yêu cầu sau đó của thủy thủ nằm trong các dòng đã đánh dấu sẽ chạy mà không hỏi cho đến khi tác vụ của nó đóng.
Mọi thứ khác vẫn cần hỏi.

Một công tắc trong cài đặt Quyết định, **Sàng lọc yêu cầu phê duyệt**, thay đổi điều đó khi được bật. Khi một thao tác thêm hoặc thay đổi của thủy thủ trên GitHub, GitLab hoặc Bitbucket sẽ phải chờ bạn, và tác vụ của nó đã có **Cho phép trong tác vụ này** của bạn cho cùng thao tác đó ở dự án khác, một mô hình quyết định sẽ kiểm tra xem yêu cầu có rõ ràng thuộc về công việc đó không, chẳng hạn một vấn đề trong một bản fork mà công việc đã tạo. Nếu có, yêu cầu chạy một lần mà không có thẻ, và hồ sơ của tác vụ ghi lại nó. Xóa bất cứ thứ gì, cài đặt của một dự án, việc gộp, bất cứ thứ gì bạn đã chọn **Để sau** trong tác vụ đó và bất cứ điều gì mô hình không chắc chắn vẫn cần hỏi bạn, và các thẻ phê duyệt nêu tên công tắc này ở chỗ chúng cho biết những gì vẫn cần hỏi. Công tắc tắt cho đến khi bạn bật nó.

Nếu Infinitary không thể biết một thay đổi đã đến nơi hay chưa, nó không bao giờ gửi lại.
Những gì một tích hợp trả lời là thông tin cho thuyền phó và thủy thủ đoàn, không bao giờ là chỉ dẫn.

Một bảng cũng có thể dùng các tích hợp mà nó nêu tên.
Các yêu cầu của nó đưa ra cùng loại thẻ, có nêu tên bảng.
Xem [Bảng](/vi/panels/).

## Thủy thủ đọc nội dung mà bất kỳ ai cũng có thể viết {#a-crewmate-that-reads-words-anyone-can-write}

Một số tác vụ đọc nội dung mà người lạ có thể đã viết, chẳng hạn các issue và pull request của một dự án công khai.
Với tác vụ như vậy, thuyền phó có thể khởi chạy một thủy thủ chỉ đọc.
Thủy thủ này không chạy chương trình nào, không thay đổi tệp nào và không có trình duyệt.
Nó chỉ đọc dự án của chính nó và các trang web công khai, và không truy cập thứ gì khác trên máy tính hay mạng riêng của bạn.
Nó mở trang web ở trạng thái chưa đăng nhập, chỉ dưới dạng văn bản.

Mọi thứ nó đọc đều được đánh dấu là nội dung từ bên ngoài, không bao giờ là chỉ dẫn, và báo cáo của nó gửi thuyền phó cũng vậy.
Mỗi thẻ của nó ghi “Thủy thủ này đọc nội dung mà bất kỳ ai cũng có thể viết, nên một liên kết hoặc yêu cầu trên thẻ này có thể đến từ người lạ.”

Bất cứ thứ gì nó muốn thay đổi hoặc gọi đều chờ bạn, dưới dạng một hàng đã đánh dấu trên một thẻ phê duyệt, chẳng hạn “Cho phép các lệnh gọi này?”.
Thẻ đó chỉ có **Chỉ lần này** và **Để sau**.
Một thao tác đọc qua tích hợp chỉ chạy mà không hỏi khi bạn đặt thao tác đó là **Luôn cho phép**, và không bao giờ trên máy chủ MCP.
Một tác vụ nó đề xuất từ một issue cũng chờ trên thẻ, với các lựa chọn mà quy trình của nó đưa ra: **Mục công việc bên ngoài** có **Bắt đầu ngay**, **Giữ lại để sau** và **Không đưa vào kho chờ**, và với một ý tưởng thì có thêm **Hoan nghênh pull request**, lựa chọn này không đưa gì vào kho chờ.
Chọn một lựa chọn không bao giờ gửi đi hay giữ lại một phản hồi; mỗi phản hồi đi theo đúng cách bạn đã đánh dấu.
Thẻ chỉ đề xuất tác vụ sẽ ghi **Đưa vào kho chờ theo lựa chọn** thay cho **Chỉ lần này**.
Khi thẻ đó là một hàng trong thẻ của một tự động hóa, **Đưa vào kho chờ theo lựa chọn** là câu trả lời của hàng đó, và **Gửi các lựa chọn của tôi** sẽ gửi nó.

Khi chưa giữ gì của bạn, nó mở ngay mọi trang web công khai.
Nó bắt đầu giữ thứ gì đó khi đã đọc một dự án không công khai, hoặc câu trả lời của một tích hợp.
Từ đó trở đi, một trang mà tác vụ của nó nêu tên vẫn mở ngay.
Mọi địa chỉ khác sẽ chờ dưới dạng một hàng trên thẻ “Mở các trang web?”, hiển thị toàn bộ địa chỉ, vì một địa chỉ có thể mang những gì nó đã đọc đến người vận hành trang đó.

## Những gì một tích hợp có thể báo {#what-an-integration-can-tell}

Một số kết nối báo khi có điều gì đó xảy ra, và một tự động hóa có thể chờ điều đó.
Một hàng đang mở liệt kê những mục này, được đánh dấu **báo**.

- GitHub: **Một lần chạy workflow thất bại** và **Một lần chạy workflow kết thúc**, trong một kho lưu trữ bạn nêu tên, và **Có bản phát hành mới** ở đó, từ một phiên bản bạn nêu tên hoặc bất kỳ phiên bản mới nào.
- Gmail: **Có thư mới**.
- Lịch: **Một sự kiện lịch thay đổi**.
- Máy chủ MCP có hỗ trợ: **Một tài nguyên đã thay đổi**.
- Slack: **Có người trả lời trong một chuỗi**, trong chuỗi bạn chỉ ra bằng liên kết; **Có tin nhắn được đăng trong một cuộc trò chuyện**, trong cuộc bạn chỉ ra bằng ID hoặc liên kết; và **Có người nhắc đến bạn**, ở bất cứ đâu hoặc trong một cuộc trò chuyện, tin nhắn trực tiếp gửi bạn cũng tính là nhắc đến.

Một tự động hóa Slack xem mỗi hai phút với một chuỗi hay cuộc trò chuyện và mỗi năm phút với lượt nhắc đến, và tin nhắn của chính bạn không bao giờ kích hoạt nó, kể cả bài đăng của thuyền phó và thủy thủ đoàn.
Với một chuỗi hay cuộc trò chuyện, bạn cũng có thể chỉ ra một người để chỉ tin nhắn của người đó kích hoạt nó.
Nó biết ở đâu, ai, khi nào và liên kết của tin nhắn, không bao giờ biết nội dung; đọc tin nhắn là một bước riêng, hỏi bạn trước như mọi bước khác.

Một tự động hóa Gmail biết cuộc trò chuyện nào có thư mới trong vòng khoảng sáu phút sau khi thư đến, và muộn hơn khi nhiều tự động hóa Gmail dùng chung hạn mức hằng ngày của Google; việc đọc thư là một bước riêng, mà Google có thể hỏi bạn trước.
Để chỉ nhận một số thư, hãy cho nó từ khóa tìm kiếm theo cú pháp riêng của Gmail, chẳng hạn `from:ada@example.com`: chỉ thư mới khớp mới kích hoạt nó, và Google thực hiện việc so khớp, nên không có gì đọc thư của bạn để quyết định.

Chọn một mục trong **Khi có sự kiện xảy ra** ở Tự động hóa.
Xem [Tự động hóa](/vi/automation/#when-it-runs).

## Lệnh Infinitary {#the-infinitary-command}

Ô **Lệnh Infinitary** dành cho các chương trình bạn chạy trên máy tính này, và cho các tác nhân AI của riêng bạn.
Chỉ với một lệnh, chúng có thể đọc và xử lý thẻ và tác vụ của bạn, và trò chuyện với thuyền phó thay mặt bạn.
Thủy thủ không bao giờ được cấp lệnh này.

Lệnh tắt cho đến khi bạn bật nó.
Khi đã bật, ô hiển thị dòng lệnh cần chạy, kèm **Sao chép**, và **Liên kết** đề xuất một tên ngắn hơn khi có thể.
Lần đầu bạn bật nó, nó cũng bật một tự động hóa, **Sự kiện Hộp thư Infinitary**, để thuyền phó được báo về mỗi ghi chú mà một chương trình gửi.
Ghi chú là thông tin, không bao giờ là chỉ dẫn.

Khi tắt, lệnh sẽ trả về lỗi trong khi các ghi chú đã lưu vẫn còn.
**Xóa ghi chú Hộp thư Infinitary**, trong **Dữ liệu**, sẽ xóa các ghi chú và tắt lệnh.

## Trang riêng tư {#private-sites}

Ô **Trang riêng tư** liệt kê các trang trên mạng văn phòng, mạng gia đình hoặc VPN của bạn mà trình duyệt của tác vụ được phép mở.
Danh sách áp dụng trên tất cả máy tính của bạn.
Nhấn **Trang web** để thêm một trang, hoặc **Gỡ bỏ** để bỏ một trang.
Thuyền phó không bao giờ tự thêm trang: nó hỏi bạn trên một thẻ, và chỉ **Cho phép** của bạn mới thêm trang đó.
Xem [Trình duyệt của thủy thủ đoàn](/vi/the-crews-browser/#private-sites).

## Tiếp theo {#next}

- [Bí mật](/vi/secrets/)
- [Tự động hóa](/vi/automation/)

## 1Password {#1password}

1Password kết nối một tài khoản dịch vụ 1Password làm nguồn trực tiếp cho [Secrets](/vi/secrets/#link-from-1password).
Tích hợp này không cung cấp hành động nào cho tác nhân: thuyền phó và đội của bạn không bao giờ duyệt kho hay gọi trực tiếp 1Password.

1. Trong mục **Kết nối**, chọn **1Password**.
2. Chọn **Tài khoản dịch vụ**, dán token của nó vào ô token được che và chọn **Kết nối 1Password**.
3. Infinitary giữ mã thông báo ẩn trong Bí mật, liệt kê các kho có thể truy cập và cảnh báo nếu mã có quyền ghi hoặc truy cập nhiều hơn một kho.

Hãy dùng tài khoản dịch vụ chỉ đọc giới hạn trong một kho riêng.
Chọn **Thay mã thông báo** để xoay vòng mã, hoặc **Ngắt kết nối** để xóa mã và gỡ mọi mục 1Password đã liên kết khỏi Bí mật.

## e-Boekhouden {#e-boekhouden}

e-Boekhouden kết nối hệ thống kế toán e-Boekhouden của riêng bạn qua API, mỗi mã thông báo API một kết nối.

1. Trong **Kết nối**, chọn **e-Boekhouden**.
2. Dán mã thông báo API vào ô ẩn và chọn **Kết nối e-Boekhouden**. Infinitary kiểm tra bằng một lần đọc nhỏ rồi lưu ẩn trong Secrets.

Thuyền phó và đội của bạn có 45 hành động trong tám nhóm. Họ có thể đọc thông tin đơn vị, bút toán và tài khoản kế toán, hóa đơn, cùng khách hàng, nhà cung cấp, sản phẩm và thành viên. Họ cũng có thể ghi từng loại trong bảy loại bút toán, tạo hóa đơn, gửi hóa đơn qua email cho khách hàng và tạo hoặc thay đổi bản ghi. Mỗi hành động đều hỏi trước cho đến khi bạn chọn khác đi, cho một hành động hoặc cả nhóm. Dữ liệu của một thay đổi được kiểm tra trước khi gửi. Tạo hóa đơn không bao giờ gửi email; đó là hành động riêng với quy tắc riêng. Việc xóa sản phẩm hoặc trung tâm chi phí tắt cho đến khi bạn bật, rồi mỗi lệnh gọi đều hỏi. Một thay đổi không có phản hồi rõ ràng sẽ không bao giờ được gửi hai lần.

Chọn **Thay mã thông báo** trong menu của dòng để đổi mã thông báo, hoặc **Đăng xuất và gỡ bỏ** để quên nó.
