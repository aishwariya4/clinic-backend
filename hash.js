// Import bcrypt for hashing passwords securely
import bcrypt from 'bcrypt';

// Define an async function to hash a sample password
const hashPassword = async () => {
  // Hash the plain text password 'admin123' with 10 salt rounds
  const hash = await bcrypt.hash('admin123', 10);

  // Output the resulting hashed password to the console
  console.log('Hashed password:', hash);
};

// Call the function to execute it
hashPassword();
