import { timeAgo } from '../utils/timeAgo';

export default function SupportTranscript({ item, forStaff = false }) {
  const replies = item.replies?.length ? item.replies : item.adminReply ? [
    { sender: 'staff', message: item.adminReply, sentAt: item.repliedAt },
  ] : [];

  return (
    <ol className="support-transcript" aria-label="Conversation">
      {[{ sender: 'user', message: item.message, sentAt: item.createdAt }, ...replies].map((entry, index) => (
        <li key={entry._id || index} className={entry.sender === 'staff' ? 'support-from-staff' : ''}>
          <div><strong>{entry.sender === 'staff' ? 'Archive team' : forStaff ? item.userName || 'User' : 'You'}</strong>
            {entry.sentAt && <time dateTime={entry.sentAt}>{timeAgo(entry.sentAt)}</time>}</div>
          <p>{entry.message}</p>
        </li>
      ))}
    </ol>
  );
}
